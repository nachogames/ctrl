# Grok Build

Cursor’s T3 Code integration is now [Grok Build](./providers-grok.md).

## MCP sign-ins

Manage your user-level servers in **Settings → Providers → Grok Build → MCP servers**. Checking status and signing in use the Cursor Agent CLI; install it on the machine running T3 Code with `curl https://cursor.com/install -fsS | bash`.

The SDK saves MCP sign-ins per folder, so each project and worktree needs its own sign-in. The **MCP** tab on a Grok Build thread's composer lists its servers and whether each is signed in for that folder; choose **Sign in** there, and the browser opens on the machine running T3 Code.

Sign-in finishes as soon as the browser hands the SDK the tokens, and threads already open in that folder pick it up on their next message. A turn that is running when you sign in finishes with the servers it started with.

To sign in once for every Grok Build thread, turn on **Share MCP sign-ins across folders** in **Settings → Providers → Grok Build**. When a thread opens or checks a folder, T3 Code copies in a sign-in for each server in `~/.cursor/mcp.json` that the folder has none for, from any folder you signed in from. A folder's own sign-in is never replaced. Servers that a project's own `.cursor/mcp.json` defines still sign in per folder. A server that replaces its refresh token on every refresh can still sign a copied sign-in out; sign in again in that folder, and that sign-in stays its own.

If a server shows **Restart to use**, the SDK could not reload that folder's sign-ins in place. Choose **Restart** in the MCP tab; the tab updates once T3 Code is back. Restart works when the desktop app or the background service runs the server, and interrupts any running turns.

## Approving MCP calls

Grok Build threads in T3 Code don't use the Cursor app's allowlist, and they can't stop to ask you on their own. To approve MCP calls yourself, turn on **Ask before MCP tools outside your allowlist** in **Settings → Providers → Grok Build**. Any MCP call your allowlist doesn't cover then waits for an approval card in the thread, even in Full access: **Allow**, **Allow for this chat**, or **Deny**.

The allowlist is the one you already keep in the Cursor app; changes there apply right away. You can add rules of your own, including deny rules, in `~/.cursor/cli-config.json`, the same format the `cursor-agent` CLI uses:

```json
{
  "permissions": {
    "allow": ["Mcp(ember:*)"],
    "deny": ["Mcp(linear:delete_*)"]
  }
}
```

The setting adds one hook to `~/.cursor/hooks.json`. It does nothing when the Cursor app or `cursor-agent` runs it, and turning the setting off removes it. T3 Code's own tools never ask. If the hook can't be installed, for example because `hooks.json` has comments, Grok Build threads won't start until you fix the file or turn the setting off. Windows isn't supported yet.
