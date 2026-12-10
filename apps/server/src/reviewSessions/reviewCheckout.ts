import type { ReviewSession } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as Projects from "../project/ProjectService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";

/**
 * Whether a checkout on `branch` holds the pull request's head. A fork's head is checked out
 * under Ctrl's own `t3code/pr-<number>/…` name (see GitManager), so that name counts too.
 */
function isPullRequestHeadBranch(
  branch: string | null,
  pullRequest: { readonly number: number; readonly headBranch: string },
): boolean {
  if (branch === null) return false;
  return (
    branch === pullRequest.headBranch ||
    branch.startsWith(`t3code/pr-${pullRequest.number}/`) ||
    branch.startsWith(`t3code-pr-${pullRequest.number}-`)
  );
}

export interface ReviewCheckout {
  readonly headBranch: string;
  /** The checkout a chat with `worktreePath` works in: that worktree, or the project root. */
  readonly cwd: string | null;
  readonly branch: string | null;
  readonly onHead: boolean;
}

/** Reads which branch a chat's checkout is on and whether it is the pull request's head. */
export const makeReadReviewCheckout = Effect.gen(function* () {
  const pullRequests = yield* PullRequestService.PullRequestService;
  const git = yield* GitWorkflow.GitWorkflowService;
  const projects = yield* Projects.ProjectService;
  return Effect.fn("ReviewCheckout.read")(function* (
    session: Pick<ReviewSession, "projectId" | "pullRequest">,
    worktreePath: string | null | undefined,
  ) {
    const summary = yield* pullRequests.summary({
      projectId: session.projectId,
      host: session.pullRequest.host,
      repository: session.pullRequest.repository,
      number: session.pullRequest.number,
    });
    const cwd =
      worktreePath ??
      (yield* projects.getById(session.projectId).pipe(
        Effect.map(
          Option.match({ onNone: () => null, onSome: (project) => project.workspaceRoot }),
        ),
        Effect.orElseSucceed(() => null),
      ));
    const branch =
      cwd === null ? null : yield* git.currentBranch(cwd).pipe(Effect.orElseSucceed(() => null));
    return {
      headBranch: summary.headBranch,
      cwd,
      branch,
      onHead: isPullRequestHeadBranch(branch, summary),
    } satisfies ReviewCheckout;
  });
});
