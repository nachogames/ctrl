# Working with threads

Use a separate thread for each task. Choose **New worktree** when a task needs its own Git branch and working directory; threads sharing a checkout share its branch, so T3 Code blocks branch switches while one is running.

## Start a thread

- **Web and desktop**: **New thread** opens the project picker when you have multiple open projects (unless the sidebar is filtered to one project). `Shift`-click to start in the current project. To reuse an existing worktree, choose **New thread in this worktree** from the branch toolbar.
- **Mobile**: **New thread** uses the current, filtered, or last-opened project. Disable **Settings → General → Use last project** to pick every time.
- **Defaults**: New threads inherit your last model and mode unless the project sets its own model default.

### Start without a project

Threads don't require a project. Pick **No project** (or press `mod+alt+n` on web/desktop) to start a scratch thread in `~/.t3/scratch/<date>-<slug>-<id>`.

- Deleting a scratch thread leaves its folder on disk.
- Git branch, worktree, and diff controls are hidden (and scratch threads are unavailable if your T3 data directory itself is inside a Git repo).
- Choose **Turn into project** from the thread menu to promote the folder into a real project in place, then **Initialize Git** if needed.

### Start in the background and multi-model runs

- **Background start** (web/desktop): Press `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) in a new thread to submit it and immediately open another draft with the same workspace mode and base branch.
- **Send and go to next** (web/desktop): Press the same shortcut in an existing idle thread to send and open the next thread in the list. After the last thread, it opens a new thread. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`.
- **Same prompt, multiple models** (web/desktop, Git projects): `Shift`-click models in a new thread's model picker to select several. Sending starts a separate thread and worktree for each model.

## Move a thread on the same machine

Choose **Move to project…** from an idle thread's menu or the command palette. The thread keeps its conversation and link. The next message runs in the destination project folder. Files stay in the folder where you left them. A chat moved to another project leaves its group; to move a whole group, choose **Move to project…** from the group's menu.

If a turn fails because its workspace folder is missing, T3 pauses sending and shows recovery options at the end of the conversation. If you restore the folder yourself, use **Check again** to re-enable sending.

- **Change project folder** opens the folder picker on the thread's machine. Threads that use the project folder pick up the new path. For a thread in a missing worktree, **Choose folder** changes that thread's workspace.
- **Continue without project** moves only this thread to an empty folder managed by T3 Code. Use **Move to project…** when you want to attach it to a project again.

## Sidebar layout and organization

- **Resize or hide** (web/desktop): Drag the sidebar's right edge past its minimum width to hide it; hover the left window edge and click or drag the handle to bring it back.
- **Drop files onto a thread** (web/desktop): Drag files from your computer onto any thread row to open it and attach them to its composer.
- **Pin and reorder**: Pin a thread from its menu or drag threads between **Pinned**, **Active**, and **Settled** (or drag out of **Snoozed** to wake). On mobile, use **Arrange threads** or **Move up / Move down** in the thread menu. Custom order syncs across devices (requires an up-to-date server).
- **Arrange by project** (web/desktop): Drag a project heading to move the project, and drag a group or a lone chat to move it within its project (saved on this client). Click a project heading to collapse or expand it. Groups and chats you have not placed yet appear at the top of their project, newest first.
- **Undo** (web/desktop): Unpinning, settling, snoozing, archiving, or discarding a draft shows a 5-second **Undo** toast (`mod+z`).
- **Titles**: Choose **Regenerate title** from a thread's menu, or customize title style in **Settings → Threads → Text generation → Thread title instructions** (global or per-project).

### Working section (beta)

Enabled by default (**Settings → General → Working section**, per device). Unpinned threads that are actively running—or waiting on subagents, watched PRs, or monitors—collapse into a **Working** section below Active, and leave it when they finish, fail, or need input: on mobile they return to the top of Active, and on web and desktop to their place under their project. Chats in a group stay under their group. Threads in a Labs thread group (beta) stay with their group in Active or Pinned.

On mobile, while enabled, Active is sorted by most recent return (manual reordering is paused until you turn it off).

### Chat groups

A chat group holds the chats that work toward one goal, such as a planning chat and the chats
that build and review its work. Chats in a group share a project and a workspace: the group's
branch, worktree, and pull request. You make and manage groups on web and desktop. The mobile
thread list shows them.

On mobile, the thread list sorts active threads under their project, with threads waiting on an
approval or answer above every project under **Needs you**. A group with two or more active chats
in a project shows as one stacked row above the project's other threads; tap it to show its chats.
Tap a project's name to fold its section, and tap again to open it. The project chips above the
list show one project at a time; only projects with unsettled threads get a chip, and a dot on a
chip means a thread there needs you or is working. To rearrange the list, tap **Edit** beside the project chips. A drag handle appears on every
project, group, and thread: projects move among projects (they fold while you drag), groups and
threads share one order inside their project, and a chat moves within its group. Open a group to
arrange its chats. Tap **Done** to finish. Project
order and the order inside each project are saved on that device; chat order inside a group is
shared with your other devices.
**Move up** and **Move down** move a thread past the next group or thread in its project. Turn off **Settings → Thread
behavior → Group by project** to go back to one list in your saved order. Search results are
always one list.

Every chat has a **Group** panel, even one on its own (see below). By default, a single chat
shows as a one-row group with the group icon; click it to open the chat. Turn off **Settings → General → Show single
chats as groups** to keep a plain chat row until a second chat joins. This changes presentation
only and does not change saved group membership.

Groups only form when you ask for one:

- **Hand off to new chat**, from a chat's menu or the command palette, asks the agent to write a
  summary and continues the work in a fresh chat. The new chat goes directly above the one it
  continues, and both are in the original chat's group. A group made for the handoff is named
  after the original chat; a group the chat already had, for example from setting a goal, keeps
  its name.
- Cmd-click (Ctrl-click on Windows and Linux) other chats to select them along with the open
  chat, then right-click and choose **Group chats**. When the open chat, or one of the others, is
  already in a group, the menu offers **Move to “group”** instead. All chats must be in the same
  project.
- Choose **Move to group…** in a chat's menu to move it into one of its project's groups that
  already has two or more chats.
- Agents can do the same with the `t3_group_*` tools, for example to group a planning chat with
  the chat it launched, or to hand off when a chat grows long.

A new group takes the name of the chat that was already there. A group formed by setting a goal
gets a short name from the goal. You can rename it at any time.

When a chat moves into a group that works in another workspace, T3 Code asks first, then switches
the chat to the group's branch and worktree. A busy chat cannot switch.

Chats in a group sit under the group's row: in the active list beneath their project, or in
**Pinned**, **Snoozed**, or **Settled** wherever the group is. Click the row to open the group's
first chat; click its arrow (or press Right and Left) to show or hide its chats. The group with
the open chat stays open. Drag chats within an expanded group to arrange
them; that member order is saved on the server and follows your other clients.
New chats appear at the top. A collapsed group shows its pull request number
and its most urgent status, and hovering it shows how many chats it holds. A chat that was handed
off is dimmed.

The **+** on a group's row (or on a single chat's row) starts a new chat on the group's branch and
worktree. The new chat shows as **New chat** inside the group, and the composer is headed **New
chat in** the group's name. It joins the group when you send its first message; **start outside
the group** under the heading drops it from the group first. The same action is in the group's
menu, in the chat header's group menu, and in the Group panel. You can bind the
`chat.newInGroup` command to a shortcut in [keybindings](./keybindings.md); it has none by
default.

The **+** on a project heading starts a new chat in that project, as its own group.
**New group** under the new chat's heading lists the project's groups; pick one to start the
chat in that group instead.

The pull request number on a group or chat row takes the color of its state. An open pull request that was
approved, or that has changes requested, shows that review outcome instead; hover the number to
read it.

The **Group** panel (`G`, the right panel launcher, or the command palette) shows the open chat's
group: its title and goal, which you can edit, cards for its branch, pull request, tickets, frontend, worktree and activity,
what is running for it, its chats, and the last handoff. **Link ticket** on the Tickets card adds
a Linear or GitHub issue link; issue numbers in the pull request title show up there on their own.
**Running** lists the servers the group's chats started and anything named for the group. Hover a
server to open or rename it, or to stop it when one of the group's chats started it; project
scripts that are not running offer **Start**. Other processes and Docker Compose containers in the
group's worktree are folded into one line; **Name it** moves one into the list. Running outlasts
handoffs, so the next chat can find the server the last one started.

On a chat that is not in a visible group, the panel shows the same cards for its workspace, its
Chats list is just that chat, and editing the title renames the chat. When other chats use the
same worktree, the panel says so and offers **Group them**. Nothing is grouped automatically.

Right-click a group to rename, pin, snooze, settle, or ungroup it. Settling a group settles its
chats, and un-settling it brings them back. A group also settles on its own once every chat in it
is settled. In a grouped chat's menu, **Pin group** and **Snooze group** act on the whole group,
while **Settle thread** moves just that chat into **Settled**. Reopening it returns it to its group. **Remove from group** takes one chat out and
leaves it on its current branch and worktree. **Ungroup** removes the group and keeps every chat
where it is.

### Thread groups (beta)

Enable **Settings → Labs → Thread groups** for each machine. The setting belongs to the machine, so web, desktop, and mobile all follow it. A group keeps threads with a shared goal together in the sidebar. Its threads can be in different projects and on different machines.

- **Add threads** (web/desktop): Open **Add to group** in a thread's menu and pick a group, or choose **New group…** to name one. Select several threads first to add them together. **Remove from group** takes a thread out.
- **Start a thread in a group** (web/desktop): Choose **New thread in group** in the group's **⋯** menu. It opens a draft that joins the group when you send it. When the group's threads are in more than one project or on more than one machine, pick where the thread starts. The draft is separate from the project's normal new-thread draft.
- **Drag** (web/desktop): In **Pinned** and **Active**, drop a thread on a group's heading or between its threads to add it. Drag a thread out of the group to remove it. Drag the heading to move the whole group.
- **Threads an agent starts**: When a thread starts another thread, the new thread joins its group. If the first thread has no group, both join a new group named after it. This also applies to a thread started on a linked machine when both machines have the setting on. A fork joins the group of the thread you forked, and a thread with no group joins a new group with its first fork. Subagents, side chats, delegated tasks, and workflow steps do not join groups, and a thread one of them starts gets no new group. A thread you take out of a group stays out. If you take the first thread out, the next thread it starts joins a new group with it.
- **Ask an agent**: Agents can read each thread's group and add or remove threads, on this machine and on linked machines. Ask one to organize your threads, or schedule a task that keeps them organized.
- **What each row shows**: Only the details that differ between the group's threads: machine, model, pull request, or project. Details that all threads share are left out.
- **Act on the group** (web/desktop): Right-click the group's heading or open its **⋯** menu. It renames or ungroups the group's threads. Pin, settle, reopen, snooze, and wake act on the threads under that heading. **Unpin group** in **Pinned** unpins every pinned thread in the group, also threads in other projects and snoozed threads. Snoozed threads stay snoozed. A group with threads in more than one section has a heading in each. Each thread still has its own menu and hover controls. **Settled** lists a large group one page at a time: a count such as **10+** means more of the group's settled threads are below **Show more**.
- **Order**: A group stays in place while its threads run, ask for input, or finish, also with the **Working** section on. The first thread in the group lists first, and new threads join below the others. Snoozed and settled threads stay in their sections.

While the setting is off for a machine, its threads list as normal threads on every device, and its agents cannot see or change groups. The threads keep their groups, which show again when you turn the setting on. A group with threads on several machines shows only the threads from machines that have it on.

Mobile shows groups. Create and edit them on web or desktop. Threads on a machine with an older server cannot join a group until you update it. Rename and ungroup do not reach archived threads, or older settled threads this device has not loaded.

### Group threads by project (beta)

Enable **Settings → Labs → Boring sidebar (group by project)** on web, desktop, or mobile (per device) to group active threads into collapsible project folders. Pinned threads stay above; Snoozed and Settled stay below. In this mode, the Working section and active thread reordering are disabled (dragging a thread onto the composer on web/desktop still works).

## Settle, snooze, and archive

| Action      | When to use          | Effect                                                                                                                                         |
| ----------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settle**  | Task is done for now | Moves to **Settled**; stays searchable; any new message reactivates it. Closes idle terminals (and stops actions with `stopOnSettle: true`).   |
| **Snooze**  | Defer until later    | Hides until wake time (thread keeps working in the background). Wakes early on approvals, questions, errors, or new messages.                  |
| **Archive** | Out of the way       | Leaves sidebar and search; lives in **Settings → Archive**. Refuses new messages (including from agents and scheduled tasks) until unarchived. |

> Tip: If a scheduled task targets a thread, settle it instead of archiving—archiving causes scheduled runs to fail.

### Settlement rules and hooks

- **Automatic settlement**: By default, environments settle threads after 7 days of inactivity or when their linked PR merges/closes (even while your apps are closed). Active work, pending questions/approvals, and waited-on background work block auto-settlement. Configure rules in **Settings → Threads** (per environment or **All environments**), including **Keep threads with a PR**.
- **Per-thread override**: Open a thread's menu → **Auto-settle behavior → Never** to exempt a single thread.
- **Drag-to-settle** (web/desktop): Press and drag down/up from a thread's **Settle**, **Un-settle**, or **Wake** button to act on a contiguous range (`Esc` cancels).
- **Offline settle/snooze**: Queues locally (**Pending** / **Waiting to sync**) and syncs on reconnect; remote changes take precedence if the thread changed in the meantime.
- **Worktree cleanup on settle**: Enable **Run in the thread's worktree when the thread settles** on a project action (or `"runOnSettle": true` in `t3.json`), e.g. `cargo clean`, to reclaim disk space automatically in worktree threads.

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

### Snooze options

Customize presets in **Settings → Threads → Snooze options** (durations like `3 hours` or times like `9:00 PM tomorrow`), or pick **Snooze → Custom…** for an exact date/time or duration. **Snooze → Indefinitely** keeps a thread snoozed until you wake it (it still wakes early on approvals, questions, errors, or new messages). Choose **Wake thread** to bring a thread back early.

## Link a pull request

The server automatically links open PRs matching an unsettled thread's branch. On web/desktop, right-click any PR link in a thread and choose **Link to thread** or **Unlink from thread** to override it. Linked PRs participate in auto-settlement.

## Find and reference work

- **Machine filter**: With more than one machine added, the machine button at the top of the sidebar limits the list to one machine's projects and threads. Each device remembers its own choice; the command palette still searches every machine.
- **Command palette** (`Cmd/Ctrl+K`): Searches threads across connected environments by title, branch, PR, project, and message contents (use `"exact phrase"` for exact matches). On mobile, use the thread list search (or `Cmd+K` on iPad with a keyboard).
- **Copy reference**: Copies the linked PR URL if one exists, otherwise a thread link that pastes into any composer as a thread chip. Use **Copy → Thread** (or **Copy thread** on mobile) to force a thread link, or **Thread ID** for scripts and the `t3` CLI.

## Usage limits, subagents, and thread details

- **Usage limits**: When a provider hits a rate/usage limit (**Limited**), press **Resume** in an empty composer after reset (or send a message). If the provider reports a reset time, choose **Resume at reset** or **Snooze until reset**—or enable defaults in **Settings → Threads** (**Resume after usage limits** / **Snooze until limits reset**).
- **Subagents**: Follow delegated work from the conversation card, **Lineage**, or the right panel's **Subagents** tab on web/desktop (which opens automatically when proactive panels are enabled, stays closed for the same subagents after dismissal until a new subagent starts, and can always be opened manually), or the **Agents** button and inspector on mobile. Stopping a parent thread also stops its delegated subagents. Subagents started internally by the provider are read-only; message the parent thread instead.
- **Running dev servers** (web/desktop): The thread details card lists local servers started by the thread's terminals or Claude agent with their ports. Click one to open it in the browser panel, or **Stop** to end it (macOS/Linux only).
- **Customize thread details**: Right-click the thread details card or open **Settings → Appearance → Thread details** to show/hide rows.

## Open a thread beside the one you are in

On web and desktop, subagents, side chats, and [threads on linked machines](./remote-access.md#read-a-linked-machines-threads) open as a tab in the right panel by default so your main thread stays visible.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

- Hold `Cmd`/`Ctrl` while clicking (or middle-click) to open in the main view instead.
- Change the default in **Settings → Chat → Open subagents and side chats in**.
- From a right-panel tab, choose **Open in main view** to promote it.
- On mobile, they open in the inspector where available, or full screen otherwise.

## Pop a thread out into its own window (beta)

In the desktop app, enable **Settings → Labs → Thread pop-out windows**, then right-click a thread in the sidebar and choose **Pop out into window**. The chat opens in its own window, so you can keep it on another screen while you work in the main window.

- The main window shows **Bring back here** for that thread. Closing the pop-out, or **Return to main window** in the right-click menu, also brings it back.
- A pop-out has the chat and composer only. A diff, file, pull request, or preview opened from it returns the thread to the main window with that panel open. **Run in terminal** returns the thread to the main window but does not run the command: run it again there.
- Pop-outs close with the main window.

## Side chats

Ask a quick side question about a thread without polluting its history. A side chat starts with the parent thread's context, folder, model, and permissions while the parent keeps working.

- **Start** (web/desktop): Send `/side <question>` or `/btw <question>`, or choose **Side chat** from the right panel's **+** menu.
- **Ask about a passage** (web/desktop): Select text in an assistant message and click **Ask in side chat**. A new side chat opens with the selection quoted in its composer. Nothing is sent until you send it, and the parent thread's draft stays as it is. The action shows once the thread's worktree is set up, and needs a server that supports side chats.
- **Find later**: Listed under **Side chats** in thread details (web/desktop) or above the composer (mobile); hidden from the main sidebar.
- **Bring results back**: Click **Add to chat** in the side chat, or `@`-mention its title in the parent composer (not readable by external OpenCode servers).
- **Lifecycle**: Closing an unused side chat deletes it. Deleting or archiving the parent thread deletes or archives its side chats.
