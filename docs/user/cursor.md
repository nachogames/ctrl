# Cursor

Run Cursor's local agent in T3 Code using your paid Cursor account or `CURSOR_API_KEY`.

## Prerequisites and sign-in

- **Node.js 22.13+** on the environment's machine.
- A **paid Cursor plan** via browser sign-in or `CURSOR_API_KEY`.
- Open **Settings → Providers → Cursor** and choose **Sign in** (works on remote environments and configured mobile instances too).

Each Cursor instance keeps its own login separate from your Cursor editor or CLI. A configured `CURSOR_API_KEY` overrides browser sign-in. **Change account** or **Sign out** stops running threads for that instance while keeping history (to revoke a key early, delete it in your Cursor dashboard).

## Capabilities and limits

- Supports streaming text, reasoning, tool activity, plans, image attachments, mid-turn text steering (steers with attachments or mode changes restart the run), and **Edit from here** / checkpoint rewind (rewinding to the first message starts a fresh session).
- **Subagents**: Cursor `task` subagents appear as read-only child threads; message the parent thread to interact.
- **Forking**: Uses a [portable handoff](./portable-handoffs.md) into a fresh Cursor session.
- **Cloud agents**: Not yet supported—runs operate locally in your T3 Code workspace.
- **Permissions**: **Full access** disables Cursor's sandbox; restricted modes enable it. On Windows, the Cursor SDK has no filesystem sandbox, so **Auto** and **Supervised** run without filesystem isolation when Cursor Auto-review is enabled, while **Auto-accept edits** cannot start on Windows.

## MCP servers and plugins

Cursor loads MCP servers and plugins from `~/.cursor/mcp.json`, `~/.cursor/plugins`, and (in **Full access** only) the project's `.cursor/mcp.json`.

Manage your user-level servers in **Settings → Providers → Cursor → MCP servers**. Checking status and signing in use Cursor's command-line tool; install it on the machine running T3 Code with `curl https://cursor.com/install -fsS | bash`.

Cursor saves MCP sign-ins per folder, so each project and worktree needs its own sign-in. The **MCP** tab on a Cursor thread's composer lists its servers and whether each is signed in for that folder; choose **Sign in** there, and the browser opens on the machine running T3 Code.

Sign-in finishes as soon as the browser hands Cursor the tokens, and threads already open in that folder pick it up on their next message. A turn that is running when you sign in finishes with the servers it started with.

To sign in once for every Cursor thread, turn on **Share MCP sign-ins across folders** in **Settings → Providers → Cursor**. When a thread opens or checks a folder, T3 Code copies in a sign-in for each server in `~/.cursor/mcp.json` that the folder has none for, from any folder you signed in from. A folder's own sign-in is never replaced. Servers that a project's own `.cursor/mcp.json` defines still sign in per folder. A server that replaces its refresh token on every refresh can still sign a copied sign-in out; sign in again in that folder, and that sign-in stays its own.

If a server shows **Restart to use**, Cursor could not reload that folder's sign-ins in place. Choose **Restart** in the MCP tab; the tab updates once T3 Code is back. Restart works when the desktop app or the background service runs the server, and interrupts any running turns.

### Approving MCP calls

Cursor threads in T3 Code don't use the Cursor app's allowlist, and they can't stop to ask you on their own. To approve MCP calls yourself, turn on **Ask before MCP tools outside your allowlist** in **Settings → Providers → Cursor**. Any MCP call your allowlist doesn't cover then waits for an approval card in the thread, even in Full access: **Allow**, **Allow for this chat**, or **Deny**.

The allowlist is the one you already keep in the Cursor app; changes there apply right away. You can add rules of your own, including deny rules, in `~/.cursor/cli-config.json`, the same format the `cursor-agent` CLI uses:

```json
{
  "permissions": {
    "allow": ["Mcp(ember:*)"],
    "deny": ["Mcp(linear:delete_*)"]
  }
}
```

The setting adds one hook to `~/.cursor/hooks.json`. It does nothing when the Cursor app or `cursor-agent` runs it, and turning the setting off removes it. T3 Code's own tools never ask. If the hook can't be installed, for example because `hooks.json` has comments, Cursor threads won't start until you fix the file or turn the setting off. Windows isn't supported yet.

### Signing in from the CLI

For OAuth MCP servers, authenticate via the CLI from the project root before starting a session:

```bash
agent mcp login <server>
```

After adding or changing skills, plugins, or MCP logins, run **Restart agent session** from the command palette.
