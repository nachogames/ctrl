import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ReviewSession } from "@t3tools/contracts/reviewSession";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as Projects from "../project/ProjectService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";

/**
 * Whether `branch` is named as the pull request's head. A fork's head is checked out under
 * Ctrl's own `t3code/pr-<number>/…` name (see GitManager), so that name counts too. A plain
 * name equal to the base branch is never the head: that is a fork opened from its own `main`.
 */
function isPullRequestHeadBranchName(
  branch: string | null,
  pullRequest: {
    readonly number: number;
    readonly headBranch: string;
    readonly baseBranch: string;
  },
): boolean {
  if (branch === null) return false;
  return (
    (branch === pullRequest.headBranch && branch !== pullRequest.baseBranch) ||
    branch.startsWith(`t3code/pr-${pullRequest.number}/`) ||
    branch.startsWith(`t3code-pr-${pullRequest.number}-`)
  );
}

/** Every pull request's own "Review #N" chat id starts with this; Ctrl manages its worktree. */
export const reviewChatIdPrefix = "pr-review:";

export interface ReviewCheckout {
  readonly headBranch: string;
  /** The checkout a chat with `worktreePath` works in: that worktree, or the project root. */
  readonly cwd: string | null;
  readonly branch: string | null;
  readonly onHead: boolean;
  /** On a branch named as the head, but without the pull request's head commit. */
  readonly behind: boolean;
}

/** Reads which branch a chat's checkout is on and whether it is the pull request's head. */
export const makeReadReviewCheckout = Effect.gen(function* () {
  const pullRequests = yield* PullRequestService.PullRequestService;
  const git = yield* GitWorkflow.GitWorkflowService;
  const projects = yield* Projects.ProjectService;
  return Effect.fn("ReviewCheckout.read")(function* (
    session: Pick<ReviewSession, "projectId" | "pullRequest" | "url">,
    worktreePath: string | null | undefined,
  ) {
    // A held summary can name a head from before a force-push made outside Ctrl.
    const summary = yield* pullRequests.summary(
      {
        projectId: session.projectId,
        host: session.pullRequest.host,
        repository: session.pullRequest.repository,
        number: session.pullRequest.number,
      },
      { bypassCache: true },
    );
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
    // Ctrl marks the branch it checked a pull request out onto, whatever the host named it
    // (`gh pr checkout` gives a fork's `main` the name `<owner>/main`).
    const named =
      isPullRequestHeadBranchName(branch, summary) ||
      (branch !== null &&
        cwd !== null &&
        (yield* git.checkedOutPullRequest({ cwd, branch, url: summary.url })));
    // The same name can be a different branch (a fork's head beside a local one), so the
    // checkout must also hold the head commit when the host reports it.
    const hasHead =
      !named || cwd === null || summary.headSha === undefined
        ? named
        : yield* git
            .headContains({ cwd, commit: summary.headSha })
            .pipe(Effect.orElseSucceed(() => false));
    return {
      headBranch: summary.headBranch,
      cwd,
      branch,
      onHead: named && hasHead,
      behind: named && !hasHead,
    } satisfies ReviewCheckout;
  });
});

/**
 * Moves the pull request's own Review chat worktree to the head the host reports now, as
 * opening the chat did, and returns where it is now. Only for that chat: preparing another chat could move it to a new worktree.
 */
export const makeRefreshReviewCheckout = Effect.gen(function* () {
  const git = yield* GitWorkflow.GitWorkflowService;
  const projects = yield* Projects.ProjectService;
  return Effect.fn("ReviewCheckout.refresh")(function* (
    session: Pick<ReviewSession, "projectId" | "url">,
    threadId: ThreadId,
  ) {
    if (!threadId.startsWith(reviewChatIdPrefix)) return null;
    const project = yield* projects
      .getById(session.projectId)
      .pipe(Effect.orElseSucceed(Option.none));
    if (Option.isNone(project)) return null;
    return yield* git
      .preparePullRequestThread({
        cwd: project.value.workspaceRoot,
        reference: session.url,
        mode: "worktree",
        threadId,
      })
      .pipe(
        Effect.map((prepared) => prepared.worktreePath),
        Effect.catch((cause) =>
          Effect.logWarning("review checkout refresh failed", { cause }).pipe(Effect.as(null)),
        ),
      );
  });
});
