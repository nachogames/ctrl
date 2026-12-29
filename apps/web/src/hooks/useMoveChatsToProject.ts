import { isHomeProject, isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProjectId,
  ThreadGroupId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { msg, useMessages } from "gt-react";

import { readableFailure } from "../components/pullRequest/pullRequestDetail.logic";
import type { MoveToProjectCandidate } from "../components/moveToProjectMenu.logic";
import { toastManager } from "../components/ui/toast";
import { projectEnvironment } from "../state/projects";
import { threadGroupCommands } from "../state/threadGroups";
import { useAtomCommand } from "../state/use-atom-command";

/**
 * Projects a chat on `environmentId` can move to: live projects there, minus "No project" and
 * Home's folder, which hold no chats of their own.
 */
export function moveToProjectCandidates(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly environmentId: EnvironmentId;
  readonly displayName: (project: EnvironmentProject) => string;
  readonly scratchWorkspaceRoot: string | null;
  readonly homeWorkspaceRoot: string | null;
}): ReadonlyArray<MoveToProjectCandidate> {
  return input.projects
    .filter(
      (project) =>
        project.environmentId === input.environmentId &&
        project.archivedAt == null &&
        !isScratchProject(project, input.scratchWorkspaceRoot) &&
        (input.homeWorkspaceRoot === null || !isHomeProject(project, input.homeWorkspaceRoot)),
    )
    .map((project) => ({ id: project.id, title: input.displayName(project) }));
}

export type MoveChatsTarget =
  | { readonly threadId: ThreadId; readonly title: string }
  | { readonly groupId: ThreadGroupId; readonly title: string };

/**
 * Moves a chat (out of its group, as the workspace dialog does) or a whole group to another
 * project, with a toast either way.
 */
export function useMoveChatsToProject() {
  const m = useMessages();
  const moveThread = useAtomCommand(projectEnvironment.moveThreadWorkspace, {
    reportFailure: false,
  });
  const moveGroup = useAtomCommand(threadGroupCommands.moveToProject, { reportFailure: false });
  return async (
    environmentId: EnvironmentId,
    target: MoveChatsTarget,
    project: { readonly id: ProjectId; readonly title: string },
  ): Promise<boolean> => {
    const result =
      "threadId" in target
        ? await moveThread({
            environmentId,
            input: {
              threadId: target.threadId,
              target: { type: "project", projectId: project.id },
            },
          })
        : await moveGroup({
            environmentId,
            input: { groupId: target.groupId, projectId: project.id },
          });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: m(msg`Could not move to ${{ project: project.title }}`),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("The server refused the move. Try again.")),
        ),
      });
      return false;
    }
    toastManager.add({
      type: "success",
      title: m(msg`Moved “${{ title: target.title }}” to ${{ project: project.title }}`),
    });
    return true;
  };
}
