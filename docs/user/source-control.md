# Source control

T3 Code integrates with GitHub, GitLab, Forgejo, Gitea, Bitbucket Cloud and Data Center, Azure DevOps, GitCafe, Cursor Origin, Linear, and Jira Cloud to clone/publish repos, review and merge pull requests, manage issues, and watch CI.

## Connect an account

Install Git and authenticate on the machine running your T3 Code server (for remote environments, do this on the remote machine), then click **Rescan** in **Settings → Source control & issues**.

| Host                      | Setup                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **GitHub**                | 1) Save a token in **Settings → Source control & issues → GitHub**, 2) set `GH_TOKEN` (`GH_ENTERPRISE_TOKEN` + `GH_HOST` for Enterprise), or 3) sign in with [GitHub CLI](https://cli.github.com/) 2.81.0+ (`gh auth login`; use `--hostname` for Enterprise). Pick accounts or disable hosts in Settings when multiple `gh` logins exist.                                                                                |
| **GitLab**                | Install [GitLab CLI](https://gitlab.com/gitlab-org/cli) and run `glab auth login`. Images and videos uploaded to a private project's merge requests load through this login on GitLab 17.4+; older versions show them as unavailable.                                                                                                                                                                                     |
| **Forgejo / Gitea**       | Install [`fj`](https://codeberg.org/forgejo-contrib/forgejo-cli) (`fj --host https://your-server auth add-token`) or [`gt`](https://gitea.com/gitea/cli) 2.0+ (`gt auth login --host https://your-server`; it replaces the archived `tea`, so sign in again). Prefers `fj`, falls back to `gt` (use `gt` for subpath-hosted servers). Use full URLs when multiple servers exist.                                          |
| **Bitbucket**             | Save a repo/project/workspace **Access token** or **Atlassian email + API token** (see [Bitbucket tokens](#bitbucket-tokens) for what access each token needs) in **Settings → Source control & issues → Bitbucket**, or set `T3CODE_BITBUCKET_ACCESS_TOKEN` / `T3CODE_BITBUCKET_EMAIL` + `T3CODE_BITBUCKET_API_TOKEN` in the server env (or [`service.env`](./background-service.md#configure-the-service-environment)). |
| **Bitbucket Data Center** | Save your **Server URL** and an **HTTP access token** in **Settings → Source control & issues → Bitbucket Data Center** (see [Bitbucket Data Center](#bitbucket-data-center)).                                                                                                                                                                                                                                            |
| **Azure DevOps**          | Install [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/), run `az extension add --name azure-devops`, then `az login`.                                                                                                                                                                                                                                                                                           |
| **GitCafe**               | Save a token in Settings, set `CAFE_TOKEN` (+ `CAFE_HOST`), or install `@gitcafe/cli` and run `cafe auth login --host https://git.cafe/api`. Line comments are not yet supported; stack merges/updates are native.                                                                                                                                                                                                        |
| **Cursor Origin**         | Install [Origin CLI](https://cursor.com/docs/origin/cli) and run `origin auth login` (`origin auth setup-git` if push prompts for credentials). Uses private HTTPS repos; GitHub-mirrored PRs stay on GitHub.                                                                                                                                                                                                             |
| **TanStack Source**       | Save a token in Settings, set `SRC_TOKEN`, or run `src auth login --web`. Supports live CI logs, private PRs on public repos, and issues.                                                                                                                                                                                                                                                                                 |

### Several GitHub accounts

With more than one `gh` login on a host, pick a login per repository owner (such as your company's organization) under **Settings → Source control & issues → GitHub**, and per repository in a project's **Source control** settings. A repository's choice wins over its owner's, then the host's account, then the active `gh` login; a login `gh` no longer holds falls through to the next. A saved token or `GH_TOKEN` still wins over every choice. Choices are set on web and desktop.

The choice covers T3 Code's own GitHub reads and writes, and agents: Codex, Claude, Antigravity, OpenCode, Pi, Muse, Kiro, and ACP registry agents get the chosen login's token as `GH_TOKEN` on github.com and GHE.com, so `gh` in their session acts as that account. Cursor and external OpenCode servers keep their own credentials, as does GitHub Copilot unless its instance sets `COPILOT_GITHUB_TOKEN`, and on GitHub Enterprise Server agents keep `gh`'s login for that host. A provider instance that sets its own `GH_TOKEN` or `GITHUB_TOKEN` keeps it. Claude picks up a changed choice on its next turn; other agents keep the token they started with until their session restarts, so stop the thread or restart the server after changing an account. Git clone, fetch, and push keep using Git's own credentials.

Update the server and every connected client before using these choices: an older client can drop them when it changes a host's account.

### Bitbucket tokens

- **Access token**: Create it in the settings of the repository, project, or workspace it should reach. It reaches nothing else. Give it read and write access to repositories and pull requests. A read-only token can show pull requests but cannot open, comment on, or merge them. For agents to read the logs of a failed pipeline, also give it read access to Pipelines; to run the pipeline again, write access too. To publish new repositories, use a workspace access token and also give it the `repository:admin` scope. A repository or project access token cannot publish.
- **Atlassian email + API token**: The token reaches every repository your Atlassian account can. Click **Create an API token** under the API token field. It opens Atlassian's token page with the Bitbucket app, every scope T3 Code uses, and a 30-day expiry already selected. You can change the expiry before you create the token. The scopes are `read:user`, `read:workspace`, `read:repository`, `write:repository`, `admin:repository`, `read:pullrequest`, `write:pullrequest`, `read:pipeline`, and `write:pipeline` (each ending in `:bitbucket`). `admin:repository` is only needed to publish new repositories. `read:pipeline` lets agents read the logs of a failed pipeline, and `write:pipeline` lets them run it again; a token created without them keeps working for everything else. Use the same scopes for a token you set in the server env. A saved access token wins over the API token, so clear the **Access token** field when you switch to an API token.

### Bitbucket Data Center

For a Bitbucket your company runs itself, version 8 or later. Bitbucket Cloud (`bitbucket.org`) has its own settings, and you can use both.

- **Server URL**: The address you open Bitbucket at, such as `https://git.example.com` or `https://example.com/bitbucket`. The host can have any name. SSH remotes are recognized too, even when SSH uses another host name.
- **HTTP access token**: In Bitbucket, open **Manage account → HTTP access tokens** and create one with write access to repositories. Everything you do from T3 Code is done as the account the token belongs to. Creating repositories in a project also needs admin access to that project.

Name repositories as `PROJECT/repository`, or `~user/repository` for a personal one. Tasks show as unresolved comments, and resolving one completes the task. T3 Code connects to one Data Center server at a time.

> Note: Git `push` and `clone` still require Git SSH/HTTPS credentials on the server, separate from API tokens.

> Note: With several `gt` servers and no `fj` login, `owner/repo` and newly published repositories go to `gt`'s default server (`gt config set default_host https://your-server`). With several `gt` accounts on one server, pick one with `gt auth switch <user> --host https://your-server`. If an SSH remote uses a different host name than the server's web address, run `gt config set ssh_host <ssh-host> --host https://your-server`.

## Show Git actions

Web and desktop hide **Git actions** by default, even after an update if you have no saved preference. To show the row, turn on **Git actions** in the thread details card's right-click menu or in **Settings → Appearance → Thread details**.

Select **Cancel** during **Push** or **Commit & push** to stop the action. This keeps any completed commits and won't undo a push the remote already accepted.

## Start, clone, or publish a project

- **New project**: Run **New project** from the command palette (`Cmd/Ctrl+K`) or **Add Project** to initialize a new Git repo in `~/.t3/projects/<slug>` with a README, icon, and first commit (optionally creating a private GitHub repo).
- **Clone**: Use **Add Project** to pick a host (enable non-GitHub hosts in **Settings → Source control & issues**) or paste a Git URL or web page URL. Cloning runs in the background so you can draft your first prompt immediately; falls back to HTTPS if SSH auth fails, and to SSH if GitHub HTTPS auth fails. Enable **Clone into host folders** (**Settings → Threads**, or **Source control** on mobile) for `ghq`-style `<host>/<owner>/<repo>` paths.
- **Publish**: For a local repo without a remote, choose **Publish Repository** in [Git actions](#show-git-actions) to create the remote, add `origin`, and push commits.

## Review turn changes

A turn's diff shows only that turn's own edits, commits, and conflict fixes—excluding unrelated files brought in by a pull, merge, or rebase. Use the branch comparison to view everything changed against your base branch.

- **Commits view** (web/desktop): Switch the Diff pane source picker to **Commits** to inspect the latest 100 local commits one by one.
- **Commit links**: Links to local commits open in the Diff pane (follows **Settings → Diffs → Open pull requests in T3 Code**; `Cmd/Ctrl+Click` opens in browser).
- **Multi-repo projects**: Use the repository picker in the Diff pane and expand per-repo rows in thread details. See [Projects with several repositories](./multi-repo-projects.md).

## Create, review, and merge pull requests

- **Create**: Commit, push, and open PRs from a thread's [Git actions](#show-git-actions). Configure AI-generated commit/PR writing style in **Settings → Source control & issues → Commits & pull requests** (**Repository conventions** or **Custom instructions**).
- **Review**: Open **Pull requests** to inspect diffs, comments, checks, commits, and request reviewers. Draft line comments stay local until submitted. If new commits are pushed while you review, click **Load new commits** before merging or submitting.
- **Saved views**: Save and update filter/sort setups under **Views → Save current view** (stored per device).
- **Mark files viewed**: Check off files in the **Code** tab to collapse them (reopens as **Changed** on new pushes). Syncs natively with GitHub; stored on your T3 Code server for other hosts.
- **Mobile**: Open **Pull requests** across environments (cached lists, details, guides, and diffs stay readable offline). Tap **Work on PR** to start a worktree thread on the PR's branch.
- **Quick actions & options**:
  - Enable **Remove agent credits when merging** in **Settings → Source control & issues** to strip recognized agent co-author/generated-by trailers on GitHub merge/squash commits (keeps human co-authors).
  - Hold `Shift` in the GitHub PR list (web/desktop) to drag-close multiple PRs (`Esc` cancels).
  - GitHub, GitLab, Azure DevOps, and Bitbucket Data Center support auto-merge; GitHub also supports approving fork workflows and opening revert PRs.
  - Azure DevOps comments must be edited on the host site; Bitbucket Cloud cannot reopen declined PRs.

### Review guides (beta)

Turn on **Settings → Source control & issues → Review guides** to add a **Guide** tab to pull requests. Click **Write guide** to have Claude or Codex read the PR in a temporary read-only checkout and produce an ordered tour of the change (highlighting **Look closely** spots and grouping mechanical changes at the end).

- Customize emphasis/ordering via **Review guide instructions** in **Settings → Source control & issues** (project-overridable).
- On web, select lines in any stop to add review comments or ask an agent about that stop.
- Agents can also generate guides for multiple PRs when asked. Choose **Rewrite guide** from the PR's **⋯** menu after new pushes.

### Pull request sharing across environments

Disabled by default. In **Settings → Environments → Pull request sharing** (**Pull request routing** on mobile), opt in trusted environments to **Read PRs** or **Read and act** so review reads/actions can route through another connected environment signed into the same account on the same host (credentials never leave their machines). Enable on both source and target environments; only grant **Read and act** to environments you control.

## Linked pull requests and watching

Threads can link multiple PRs (even across repos on the same host). Creating a PR via Git actions, `gh pr create`, `glab mr create`, or an agent's `link_pull_request` links it automatically; manage links from **Linked items** or the command palette.
For a custom review URL, give the agent the full URL, repository path, and numeric review ID.
Without a supported hosting integration, the link is saved but its status cannot be tracked.

- **Agent PR tools**: Agents can read, open, update, comment on, and merge PRs in the thread's repo using your configured sign-in (refusing merges if the head moved since last read).
- **Watch / babysit a PR**: Ask an agent to watch or babysit a PR (or toggle it in **Linked items** / click the eye icon in thread details). The server checks watched PRs every 2 minutes. On hosts like Forgejo that offer separate check results but no live updates, it also polls running checks every 30 seconds. It wakes the agent when a check fails or needs maintainer approval, required checks pass, someone else comments or reviews, a conflict appears, the PR leaves the merge queue, or the PR merges or closes.
  - Watched threads stay in the **Working** section while checks run (or until merge/close if the agent is waiting to act) and never auto-settle.
  - Watching stops automatically on merge/close, Stop, settle/archive, 10 comment-only wakes in a row, or 8 consecutive read failures. Subagents cannot watch PRs—the parent thread watches instead.

## GitHub stacks

The Pull requests page displays stack layer positions and navigation:

- **Merge stack**: Merges the selected PR and every open layer below it together, respecting branch rules and merge queues.
- **Rebase stack**: Updates remote branches bottom-to-top without modifying your local checkout (may rewrite history and restart checks).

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

Open **Issues** from the sidebar utility row or **Open issues** in the command palette to browse, filter, search, save views, comment, edit, and transition issues across GitHub, GitLab, Azure DevOps, Forgejo, Linear, and Jira Cloud.

- **Linear**: Connect an API key in **Settings → Source control & issues** and bind one or more teams per project (supports multiple Linear accounts). Agents file new issues in the first bound team unless another is named. An issue linked by its full URL needs no binding: any thread, No project threads included, can open and change an issue from a connected workspace, as far as your Linear account allows.
- **Jira Cloud**: Connect your site (`yourteam.atlassian.net`), account email, and an [API token](https://id.atlassian.com/manage-profile/security/api-tokens) in **Settings → Source control & issues**, then bind Jira projects (supports multiple Jira sites and accounts). Issues move along their workflow's transitions; reactions and linked pull requests are not available, and new issues are filed as a Task. On a Jira Service Management issue, a comment is an **Internal note** the customer never sees unless you switch it to **Reply to customer** before sending.
- **Link to threads**: Click **Link to this thread** on an issue beside a thread (or let agents call `link_issue`) to track it in **Linked items**.
- Remote issue writes require the `source-control:write` scope.

## Troubleshooting

- **Not authenticated**: Run the host's CLI login on the server and click **Rescan** (for Bitbucket/tokens, verify Settings or server env vars).
- **GitHub verification fails**: Upgrade `gh` to 2.81.0+ or save a token in Settings.
- **Push fails**: Check Git SSH/HTTPS credentials separately from API auth.
- **Background fetch or start from origin cannot authenticate, but `git fetch` works**: These fetches never prompt, so T3 Code clears `GIT_ASKPASS` for them. If a helper that never opens a dialog or waits for input supplies your credentials, set `T3CODE_GIT_PRESERVE_ASKPASS=1` in the server's environment (for the background service, in [`service.env`](./background-service.md#configure-the-service-environment)).
- **Fork PR badge missing**: Set upstream with `git branch --set-upstream-to=<remote>/<branch>`.
