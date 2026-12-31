# Working with threads

## Start a thread

Choose **New thread** and a project. On web or desktop, Shift-click to use the current project. Mobile reuses the last project unless you turn off **Settings → General → Use last project**.

Threads in one checkout share files and a branch. Choose **New worktree** for isolation, or **New thread in this worktree** in the branch toolbar to share one. On web and desktop, Shift-click several models in a new Git thread to give each the same prompt in its own worktree.

Press `Cmd/Ctrl+Enter` to send and open another draft or, from an idle thread, advance to the next thread. Add Shift if that's already your send shortcut.

### Start without a project

Pick **No project** (`mod+alt+n` on web or desktop). **Turn into project** keeps the scratch folder in place. Use [Git actions](./source-control.md#show-git-actions) → **Initialize Git** for version control. Deleting the thread leaves its folder under `~/.t3/scratch`. Scratch threads aren't available inside a Git-managed T3 data directory.

## Move or repair a thread

Choose **Move to project…** on an idle thread. The conversation and link follow you. Files stay behind. A chat moved to another project leaves its group; to move a whole group, choose **Move to project…** from the group's menu. [Moving between machines](./remote-access.md#continue-a-thread-on-another-machine) can transfer files too.

For a missing workspace, restore it and choose **Check again**, **Choose folder** for a worktree, or **Continue without project** for an empty folder. **Change project folder** affects every thread using that project folder.

## Find and organize work

- With more than one machine, the machine button at the top of the sidebar shows one machine's projects and threads (remembered per device; the command palette still searches every machine).
- Search by title, branch, PR, project or message with `Cmd/Ctrl+K` or mobile thread search. Quote an exact phrase. Missing results? On web or desktop check **Projects → All environments** beside Search. Drag the left window edge to restore a hidden sidebar.
- **Copy reference** prefers the PR. Use **Copy link** (**Copy thread** on mobile) for the conversation or **Copy other → Thread ID** for scripts.
- Pin or drag threads to reorder them. On web and desktop, drag a project heading to move the project, or a group or lone chat to move it within its project; click a heading to fold it. On mobile use **Arrange threads**. **Settings → General → Working section** moves busy threads out of Active until they finish or need you, then back to their place under their project (top of Active on mobile, where Active sorts by most recent return while it's on). **Boring sidebar (group by project)** disables this and manual thread ordering.
- T3 Code's **Settings → Labs → Thread groups** beta is on the mobile app only, separate from Ctrl's [chat groups](#chat-groups). Long-press a thread → **More** to add, move or remove it.

## Chat groups

A chat group holds the chats working toward one goal, such as a plan and the chats that build and review it. They share a project, branch, worktree and pull request. Make and manage groups on web and desktop; mobile shows them.

Groups form only when you ask:

- **Hand off to new chat** (chat menu or command palette) has the agent write a summary and continues in a fresh chat in the same group.
- Cmd/Ctrl-click other chats, right-click and choose **Group chats** (or **Move to "group"**). All must share a project.
- **Move to group…** in a chat's menu, or agents using the `t3_group_*` tools.

If the group works in another workspace, T3 Code asks before switching the chat to the group's branch and worktree. A busy chat can't switch.

Click a group's row to open its first chat, or its arrow to show its chats; drag to reorder them (synced across devices). A collapsed group shows its PR number, colored by state, and its most urgent status. The **+** on a group's row starts a chat on its branch and worktree that joins when you send (**start outside the group** drops it). Bind `chat.newInGroup` in [keybindings](./keybindings.md). The **+** on a project heading starts a chat as its own group. Single chats show as one-row groups unless you turn off **Settings → General → Show single chats as groups**.

The **Group** panel (`G` or the right panel launcher) shows the title and goal, cards for branch, PR, tickets, worktree and activity, what is running for the group, its chats and the last handoff. **Link ticket** adds a Linear or GitHub issue. When other chats share the worktree it offers **Group them**.

Right-click a group to rename, pin, snooze, settle or ungroup it. A group settles once all its chats do. **Remove from group** takes one chat out on its current branch.

On mobile, active threads sort under their project, with threads that need you under **Needs you**. A group with two or more active chats shows as one stacked row. Tap **Edit** beside the project chips to drag projects, groups and threads. Turn off **Settings → Thread behavior → Group by project** for one list.

## Settle, snooze, and archive

Use the thread menu. On web and desktop, `mod+z` undoes a change while the notice is visible.

- **Snooze** until a preset time, **Custom…** or **Indefinitely**. Work continues. Input requests, errors and messages can wake it early. Expand **Snoozed** in the sidebar and choose **Wake thread**. Edit presets in **Settings → Threads → Snooze options**.
- **Settle** keeps the thread searchable. Reopen from **Settled** or send a message. Idle terminals close and [settle actions](./t3-json.md) can run. Check [worktree cleanup](./project-settings.md#storage-cleanup) before leaving uncommitted work.
- **Archive** removes it from search and blocks messages, including scheduled tasks. Restore in **Settings → Archive**.

On web and desktop, drag from **Settle**, **Un-settle** or **Wake** across several rows. Press `Esc` to cancel.

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

## Link a pull request

Open PRs matching the branch link automatically. Right-click a PR link on web or desktop to link or unlink it. By default, seven idle days or a merged or closed PR can settle a thread. Other open linked PRs prevent PR-based settlement. Active work and pending input block automatic settlement.

Change the rules in **Settings → Threads** or choose the thread title → **Auto-settle behavior → Never**. See [PR watching](./source-control.md#linked-pull-requests-and-watching).

## Resume after a usage limit

Choose **Resume** in an empty composer after reset. If the provider gives a reset time, choose **Resume at reset** or **Snooze until reset**. Set defaults in **Settings → Threads**. Choose **Cancel auto-resume** to stop retries.

- **Delegated work** can wait up to five minutes for a known quota reset. For longer waits, the parent receives the limit and reset time. Settling or archiving the parent prevents automatic retries of its local subagents. A **Resume at reset** choice on the child still applies. Cancel a task you’ve replaced so it stays stopped.
- **Workflow steps** follow the workflow’s retry policy. You can still choose **Resume at reset** on a specific step.

## Side chats

On web or desktop send `/side <question>` or `/btw <question>`, or select reply text and choose **Ask in side chat**. The side chat shares the parent's folder, permissions and starting context. Find it under **Side chats** in thread details or above the mobile composer. Choose **Add to chat** to bring back results. Deleting or archiving the parent also affects its side chats.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

Side chats and [subagents](./subagents.md) open beside the thread. Cmd/Ctrl-click to open in the main view. Change the default in **Settings → Chat**. For a separate desktop window enable **Settings → Labs → Thread pop-out windows** and choose **Pop out into window** from the thread menu.
