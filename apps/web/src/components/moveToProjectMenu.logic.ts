import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

/** A target project dispatches as `move-to-project:<projectId>`, within the chat's environment. */
export type MoveToProjectMenuId = "move-to-project" | `move-to-project:${string}`;

export interface MoveToProjectCandidate {
  readonly id: ProjectId;
  readonly title: string;
}

/**
 * A group's "Move to project…" lists the other projects on its machine, by title. Left out when
 * there are none; disabled while a chat in it is running, since the server refuses that move.
 */
export function buildMoveToProjectMenuItems(
  input: {
    readonly projects: ReadonlyArray<MoveToProjectCandidate>;
    readonly currentProjectId: ProjectId;
    readonly running: boolean;
  },
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<MoveToProjectMenuId>> {
  const targets = input.projects
    .filter((project) => project.id !== input.currentProjectId)
    .toSorted((left, right) => left.title.localeCompare(right.title));
  if (targets.length === 0) return [];
  return [
    {
      id: "move-to-project",
      label: input.running
        ? resolve(msg("Move to project (wait for the turn to finish)"))
        : resolve(msg("Move to project…")),
      icon: "folder-input",
      disabled: input.running,
      children: targets.map((project) => ({
        id: `move-to-project:${project.id}` as const,
        label: project.title,
      })),
    },
  ];
}

/** The target project of a `move-to-project:<projectId>` action; null for any other id. */
export function parseMoveToProjectTarget(action: string): string | null {
  const prefix = "move-to-project:";
  return action.startsWith(prefix) && action.length > prefix.length
    ? action.slice(prefix.length)
    : null;
}
