import type { ThreadGroupId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

/**
 * Ids for a chat's "Move to group…" submenu and "Remove from group". A target
 * group dispatches as `move-to-group:<groupId>`; group ids are unique within
 * the chat's environment, which is the only one the submenu lists.
 */
export type MoveToGroupMenuId = "move-to-group" | `move-to-group:${string}` | "remove-from-group";

export interface MoveToGroupCandidate {
  readonly id: ThreadGroupId;
  readonly title: string;
  /** Newest member activity; the submenu lists the most active group first. */
  readonly activityMs: number;
  /** Only groups of two or more chats show; a hidden group is its lone chat. */
  readonly visible: boolean;
}

/**
 * "Move to group…" lists the chat's project's visible groups (the current one
 * checked and disabled), and is left out when there are none. "Remove from
 * group" follows for a chat in a visible group only.
 */
export function buildMoveToGroupMenuItems(
  input: {
    readonly groups: ReadonlyArray<MoveToGroupCandidate>;
    readonly currentGroupId: ThreadGroupId | null;
  },
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<MoveToGroupMenuId>> {
  const groups = input.groups
    .filter((group) => group.visible)
    .toSorted((left, right) => right.activityMs - left.activityMs);
  const inVisibleGroup = groups.some((group) => group.id === input.currentGroupId);
  return [
    ...(groups.length > 0
      ? [
          {
            id: "move-to-group" as const,
            label: resolve(msg("Move to group…")),
            children: groups.map((group) => ({
              id: `move-to-group:${group.id}` as const,
              label: group.title,
              ...(group.id === input.currentGroupId ? { checked: true, disabled: true } : {}),
            })),
          },
        ]
      : []),
    ...(inVisibleGroup
      ? [{ id: "remove-from-group" as const, label: resolve(msg("Remove from group")) }]
      : []),
  ];
}

/** The target group of a `move-to-group:<groupId>` action; null for any other id. */
export function parseMoveToGroupTarget(action: string): string | null {
  const prefix = "move-to-group:";
  return action.startsWith(prefix) && action.length > prefix.length
    ? action.slice(prefix.length)
    : null;
}

/** The server refused a move because the chat works in another workspace than the group. */
export function isThreadGroupWorkspaceMismatch(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "ThreadGroupMutationError" &&
    "reason" in error &&
    error.reason === "workspace-mismatch"
  );
}

export function workspaceMismatchConfirmMessage(input: {
  readonly chatTitle: string;
  readonly group: {
    readonly title: string;
    readonly branch: string | null;
    readonly worktreePath: string | null;
  };
}): string {
  const { group } = input;
  const branch = group.branch === null ? "" : ` (${group.branch})`;
  const where = group.worktreePath ?? "the project's main checkout";
  return [
    `Move “${input.chatTitle}” into “${group.title}”?`,
    `It will switch to the group's workspace${branch} and continue in ${where}.`,
  ].join("\n");
}

export type MoveWithWorkspaceConfirmOutcome<R> =
  | { readonly kind: "moved" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly result: R };

/**
 * Moves a chat into a group. When the server reports a workspace mismatch it
 * asks the user, then retries once adopting the group's workspace. Any other
 * failure, or a failure of the retry, is returned for the caller to report.
 */
export async function moveWithWorkspaceConfirm<R extends { readonly _tag: string }>(input: {
  readonly move: (adoptGroupWorkspace: boolean) => Promise<R>;
  readonly failureOf: (result: R) => unknown;
  readonly confirm: () => Promise<boolean>;
}): Promise<MoveWithWorkspaceConfirmOutcome<R>> {
  const first = await input.move(false);
  if (first._tag === "Success") return { kind: "moved" };
  if (!isThreadGroupWorkspaceMismatch(input.failureOf(first))) {
    return { kind: "failed", result: first };
  }
  if (!(await input.confirm())) return { kind: "cancelled" };
  const retry = await input.move(true);
  return retry._tag === "Success" ? { kind: "moved" } : { kind: "failed", result: retry };
}

/** A chat joining a group formed from `target` must switch workspace when either differs. */
export function workspacesDiffer(
  left: { readonly branch: string | null; readonly worktreePath: string | null },
  right: { readonly branch: string | null; readonly worktreePath: string | null },
): boolean {
  return left.worktreePath !== right.worktreePath || left.branch !== right.branch;
}

export type GroupWithTargetOutcome<G> =
  | { readonly kind: "grouped"; readonly group: G }
  | { readonly kind: "cancelled" }
  | { readonly kind: "create-failed" }
  | { readonly kind: "move-failed"; readonly cleanedUp: boolean };

/**
 * Drag onto a lone chat: the dragged chat joins a new group formed from the
 * target. The workspace confirm comes before anything is created, so a
 * decline changes nothing; a failed move deletes the new group again, so the
 * target never ends up alone in a group it did not ask for.
 */
export async function groupWithTarget<G>(input: {
  readonly needsWorkspaceSwitch: boolean;
  readonly confirm: () => Promise<boolean>;
  /** Null when the create failed (the caller reports it). */
  readonly create: () => Promise<G | null>;
  /** False when the move failed (the caller reports it). */
  readonly move: (group: G, adoptGroupWorkspace: boolean) => Promise<boolean>;
  /** False when the cleanup failed. */
  readonly deleteGroup: (group: G) => Promise<boolean>;
}): Promise<GroupWithTargetOutcome<G>> {
  if (input.needsWorkspaceSwitch && !(await input.confirm())) return { kind: "cancelled" };
  const group = await input.create();
  if (group === null) return { kind: "create-failed" };
  if (await input.move(group, input.needsWorkspaceSwitch)) return { kind: "grouped", group };
  return { kind: "move-failed", cleanedUp: await input.deleteGroup(group) };
}

interface GroupableThread {
  readonly environmentId: string;
  readonly projectId: string;
  readonly groupId?: ThreadGroupId | null | undefined;
}

/**
 * Where "Group chats" puts a multi-selection: `anchor`'s group, else the one
 * group among them (null id: a new group around `anchor`). Null when they
 * span projects or machines, or nothing would move.
 */
export function resolveGroupThreadsTarget(
  threads: ReadonlyArray<GroupableThread>,
  anchor: GroupableThread,
): { readonly groupId: ThreadGroupId | null; readonly moving: number } | null {
  if (
    threads.length < 2 ||
    threads.some(
      (thread) =>
        thread.environmentId !== anchor.environmentId || thread.projectId !== anchor.projectId,
    )
  ) {
    return null;
  }
  const groupIds = new Set(threads.flatMap((thread) => (thread.groupId ? [thread.groupId] : [])));
  const groupId = anchor.groupId ?? (groupIds.size === 1 ? [...groupIds][0]! : null);
  // A new group starts as the anchor; an existing one takes everyone not in it.
  const moving = threads.filter((thread) =>
    groupId === null ? thread !== anchor : thread.groupId !== groupId,
  ).length;
  return moving === 0 ? null : { groupId, moving };
}
