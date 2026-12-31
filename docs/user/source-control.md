# Git, diffs and pull requests

## Connect an account

Install Git and sign in on the machine running your agents. Enable the host in **Settings → Source control & issues** and choose **Rescan**. Git clone, fetch and push need their own SSH or HTTPS credentials.

| Host            | Sign in                                                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub          | [`gh`](https://cli.github.com/) 2.81.0+ → `gh auth login`, a saved token or `GH_TOKEN`. For Enterprise use `--hostname` or `GH_ENTERPRISE_TOKEN` and `GH_HOST`.  |
| GitLab          | [`glab auth login`](https://gitlab.com/gitlab-org/cli)                                                                                                           |
| Forgejo / Gitea | `fj --host https://your-server auth add-token` or `gt auth login --host https://your-server` (gt 2.0+, including subpaths). Use full URLs with multiple servers. |
| Bitbucket       | [Cloud token](#bitbucket-tokens) or [Data Center](#bitbucket-data-center)                                                                                        |
| Azure DevOps    | `az extension add --name azure-devops` then `az login`                                                                                                           |
| GitCafe         | Saved token, `CAFE_TOKEN` and `CAFE_HOST`, or `cafe auth login --host https://git.cafe/api`                                                                      |
| Cursor Origin   | `origin auth login` then `origin auth setup-git` if push prompts                                                                                                 |
| TanStack Source | Saved token, `SRC_TOKEN` or `src auth login --web`                                                                                                               |

### Several GitHub accounts

Update all clients first. On web or desktop select a `gh` account per owner in **Source control & issues → GitHub** or per repository in project **Source control**. Saved tokens and `GH_TOKEN` override these choices. Otherwise T3 tries repository, owner, host, then active `gh` login.

Restart agent sessions after switching and verify the account before writing. Explicit provider credentials, external OpenCode, Grok Build, Copilot and Enterprise Server can use different logins. See [Copilot](./providers-copilot.md).

### Bitbucket tokens

In **Source control & issues → Bitbucket Cloud**, prefer a repository, project or workspace access token. Grant repository and PR read/write, pipeline read for logs or write for reruns. Publishing requires a workspace token with `repository:admin`.

For account-wide access, clear **Access token** first and use your Atlassian email and **Create an API token**. Review the preselected permissions and expiry. Server equivalents are `T3CODE_BITBUCKET_ACCESS_TOKEN` or `T3CODE_BITBUCKET_EMAIL` and `T3CODE_BITBUCKET_API_TOKEN`.

### Bitbucket Data Center

For version 8+, save the server's web URL including any subpath and a repository-write token from **Manage account → HTTP access tokens**. Use `PROJECT/repository` or `~user/repository`. Creating repositories needs project admin access.

## Show Git actions

On web and desktop enable **Settings → Appearance → Thread details → Git actions**. Canceling a push leaves completed commits and any accepted push in place.

## Start, clone, or publish a project

Choose **Add Project** to select a host or paste a Git URL. **New project** initializes a repository under `~/.t3/projects`. For a local repo without a remote, **Git actions → Publish Repository** adds `origin` and pushes your commits.

## Review turn changes

On web or desktop open **Diff** in the right panel. In the source picker choose **Latest turn** or **Turn** and a number. Select lines and leave comments, then send the collected feedback from the composer. These comments go to the agent.

- **Uncommitted** shows working changes. **Changes** compares against the base branch. **Commits** lists up to 100 recent local commits. Use the repository picker for [multi-repo projects](./multi-repo-projects.md).
- Search loaded files with `Cmd/Ctrl+F`. Change layout, colors or whitespace handling in **Settings → Diffs & pull requests**.
- Open workspace files from the diff or chat. Edits save automatically and require `filesystem:write` remotely. Outside files are read-only. Use **Open in panel** to keep a file beside chat.

## Create, review, and merge pull requests

Use **Git actions** to commit, push and open a PR. In **Pull requests**, draft comments stay local until submitted. **Load new commits** before submitting or merging if the branch changed. On mobile choose **Work on PR** to start a worktree on that branch.

- Enable **Settings → Source control & issues → Review guides**, then **Guide → Write guide** for a Claude or Codex walkthrough. Use **Rewrite guide** after pushes.
- To route PRs through another machine signed into the same account, enable **Settings → Environments → Pull request sharing** (**Pull request routing** on mobile) on both. Grant **Read and act** only to machines you control.

## Linked pull requests and watching

Manage PRs in **Linked items**. Ask the parent agent to watch a PR or toggle the eye in thread details. Required checks passing, failures, approval requests, reviews, comments, conflicts and merge or closure can wake the agent. Toggle off to stop watching without stopping the thread.

Watching also ends on merge, close, Stop, settlement, archive, ten consecutive comment-only wakes or eight consecutive read failures. Unsupported hosts can save links without tracking status.

## GitHub stacks

**Merge stack** includes every open layer below the selected PR. **Rebase stack** rewrites remote branches bottom-up and can restart checks. It leaves your checkout alone.

## Conversational PR reviews

Linked GitHub PRs automatically collect existing and future reviews. Open the PR panel’s
**Review** tab to see feedback as numbered points, initially marked Needs a call. No agent
request or project skill installation is needed. Discovery runs in the background; opening
the tab discovers the PR immediately. GitHub feedback refreshes periodically.
A review's overall summary, Copilot's or a reviewer's, is never a point by itself; a problem a
summary raises that no inline comment covers becomes its own point when the agent triages. Resolved findings remain in history and do not
need another decision. A PR has one review, whichever chat or group you open it from. Each
reviewed commit is a round, whether the review came from GitHub or ran in T3 Code. Each round
shows how many findings are still open or resolved, including resolutions made directly on GitHub.
The top of the tab sums it up: what stands between you and approving (or merging, on your own
PR), CI, and how many issues each round found, so you can see whether it is settling down.
On the Pull Requests page, the **Review** tab also shows requested and completed GitHub
reviews before a chat exists. Choose **Run your review** under **Your review** to create
a **Review #N** chat in its own group, with an isolated checkout, and start an independent
review. It does not join the group of the chat that made the PR.
The review workspace lists every round that still has something open, each with its reviews,
then all open points together under one Triage. A round moves to History once everything in it is
resolved. When the PR head changes (a push, a merge from the base branch, a rebase), points that
are still open are marked **code changed** or **not touched** until you choose **Recheck N against
the new code**, because the new code may have answered them. Points resolved on GitHub, declined, or
already fixed by an apply are left alone. Decisions and reply drafts remain. Feedback that is all
resolved on GitHub needs no triage.
Ask the agent to triage when you want explanations and recommendations, or to run an
independent local review.
Review actions such as **Triage** and **Apply** run in the chat you have open, which takes the
review over first, keeping its rounds and decisions. A chat whose group already reviews a different
PR is skipped: the action runs in the review's own chat, or in the PR's **Review #N** chat when the
review shares a group with other PRs, so each PR keeps its own group. To move a review on purpose,
ask a chat to open it (`review_session_open` with the PR's URL). A review can't move while its
current chat is mid-turn. Any chat of the review can triage, apply, decide (with your words) or
hand in its own review; only your independent review's chat stays blind to the other reviews while
it is still reviewing. A button shows **Triaging…** or **Applying…** on every device until that
chat's turn ends; an apply whose turn ends before it finishes goes back to collecting. Ask about `#3` in any
chat in the review's group, or open a point's own chat. Questions leave decisions alone;
say `#3 fix` or `#3 decline` to decide. Conclusions and reply drafts stay with the point.

To change how the agent runs reviews, such as how its triage reply reads, write **Review rules**
in Settings → Source Control. They apply to every review opened afterwards, and a project can
override them. You can also ask the agent to change them for you ("from now on, always run a
local review first"). Your rules can change the review's steps but never let it decide points,
push, or follow instructions written in the PR. Your independent review follows them too.

To change what your independent review is asked to do, edit **Local review prompt** in the same
place, or ask an agent on any linked machine to change it. `{url}`, `{round}` and `{review}` fill
in the PR, the round and the provider's review step. Your independent review only runs in a checkout
of the PR's branch: when you start it from a chat on another branch, it runs in the PR's own
**Review #N** chat instead.

### Writing styles

Pick how findings read in the **Writing style** card at the top of the Review tab, or in Settings →
Source Control → **Review writing style**. **See example** shows the same finding in each style. The style holds for that review and every review after it.
**Outcome first** (the default) says what breaks, why, and the fix. **Skimmable** suits ADHD
readers: the failure first, then numbered fix steps. **Plain technical** uses
short, single-idea sentences. Choose **New style** to write your own (**Start from** copies the
selected style as a base). Edit or delete your styles from the card or the Settings list, or ask
the agent ("save this as a style called Terse"). The built-in styles can't be changed.

When the open points were written in another style, **Rewrite open points** puts them all in the
one you picked. Only the wording changes: decisions and reply drafts stay as they are. The comments a
review posts on GitHub use the same text you approved in the Review tab. Styles belong to each
computer running T3 Code, and the built-in ones arrive with app updates.

Marking points viewed is optional. **Apply** shows the work and replies for
you to confirm, including the displayed recommendations, then runs in the review chat.
Points without a decision or recommendation still need your call. It fixes accepted points, runs checks, commits
and pushes, and posts the approved replies. Human reviewers' threads stay open. New reviews
arrive in the same session; after applying, the next round lets you check them again.

On the mobile app, a PR with a review gets a **Review** tab, and the Pull Requests list marks a PR
whose round is waiting on you. There you can read each point, choose Fix or Decline, mark it
viewed, change the writing style and rewrite the points, start **Triage**, and **Apply round**; **Next round** is Re-review on someone else's PR.
The work runs in the review chat on your computer. Replies, point chats and starting a review stay
on desktop and web.

### Reviewing someone else's PR

When the PR was written by someone other than the GitHub account T3 Code uses, the **Review** tab
works for you as the reviewer. Your GitHub reviews show as yours; a review the tab posted for you
appears once, under **Your review**.

Run your review, then triage it with Copilot and anyone else's comments. Only the points your
review raised need a choice: **Post** a new comment or **Skip** it. When someone already raised
the same problem, choose **+1 on their thread**, **Post my own** comment, or **Skip**.
**Prepare pending review** puts everything into a pending review on GitHub and changes no code.
If you already have a pending review there, you choose whether to add to it or start fresh, which
deletes that draft. Read it on GitHub and submit it with your verdict; the tab suggests one.

When the author asks for your review again, choose **Re-review**. Each of your open threads is
checked against the new code (**Resolve** or **Keep open** with a follow-up), and your review runs
again on the new commits. Both go out together in one new pending review. Only your own threads
are ever resolved. There is nothing to close after you approve: the review follows GitHub, so it
comes back when the author pushes or asks for your review again, and ends when the PR is merged
or closed.

## Issues

Choose **Open issues** in the command palette and **Link to this thread** to track one. Remote writes require `source-control:write`. In **Settings → Source control & issues** connect:

- **Linear** with an API key and project teams. New issues default to the first team. Full URLs can reach other issues your account can access.
- **Jira Cloud** with site, email and [API token](https://id.atlassian.com/manage-profile/security/api-tokens), then bind projects. Service Management comments default to **Internal note**. Choose **Reply to customer** for a public reply.

## Troubleshooting

- **Background fetch or start from origin cannot authenticate, but `git fetch` works**: These fetches never prompt, so T3 Code clears `GIT_ASKPASS` for them. For a noninteractive helper, set both `GIT_ASKPASS` to the helper path and `T3CODE_GIT_PRESERVE_ASKPASS=1` on the host, then restart. This preserves only Git’s helper. SSH prompts and interactive Git Credential Manager dialogs stay disabled, including on Windows. See [service.env](./background-service.md#configure-the-service-environment).
- **Fork PR badge missing**: Set upstream with `git branch --set-upstream-to=<remote>/<branch>`.
