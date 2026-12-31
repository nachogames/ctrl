# Codex

Choose **Set up** on the Welcome page or **Settings → Providers → Codex → Sign in**. For another device, enable device code sign-in in ChatGPT security settings and enter the displayed code on the linked page. Alternatively choose **Use API key** or run `codex login` on the host.

## Use multiple accounts

Choose **Settings → Providers → Add provider → Codex** for a second CLI login. Sign in on the host using a fresh directory.

```bash
mkdir -p ~/.codex_personal
CODEX_HOME=~/.codex_personal codex login
```

| Instance       | Config folder | Account folder      |
| -------------- | ------------- | ------------------- |
| Codex Work     | `~/.codex`    | _(leave empty)_     |
| Codex Personal | `~/.codex`    | `~/.codex_personal` |

![Settings → Providers with a Codex instance selected; its Config folder and Account folder fields are highlighted](./images/provider-instance-card.webp)

- Both instances must share the same **Config folder**. Keep the account folder fresh—don't copy your full Codex home into it.
- The second account needs file-based credential storage (`auth.json`); see [OpenAI's credential storage guide](https://learn.chatgpt.com/docs/auth#credential-storage).
- Use a separate **Config folder** (no account folder) if you want completely isolated sessions.

To switch accounts mid-thread, pick another compatible Codex instance sharing the same **Config folder** from the model picker.

## Connect a ChatGPT account

**Add provider → Codex → Connect a ChatGPT account instead** (**ChatGPT** on mobile) runs a separate copy without CLI features such as image generation, subagents and usage windows. If remote sign-in stalls, paste the full localhost redirect into the sign-in panel.

On web or desktop finish work before **Switch to Codex CLI → Switch**. Switching stops running threads and resumes from summaries. Check the CLI login first, especially on the main instance. **Switch back** reverses the choice.

## Features and options

- **Persistent** reasoning can consume limits faster. T3 Code overrides `model_reasoning_effort` when you explicitly select a level.
- For supported accounts enable image generation in new sessions with `-c features.image_generation=true` in **Launch arguments**. For audio install and enable Sound and type `$sound`.
- For MCP OAuth select **Settings → Tools → Sign in**, approve in your browser and paste the redirect into **Finish sign-in**.
- `/feedback <description>` uploads the conversation and Codex logs to OpenAI.

## OpenAI Chrome extension

Using your signed-in Chrome profile via [OpenAI's Chrome extension](https://learn.chatgpt.com/docs/chrome-extension) requires a browser connection for the Codex thread. For remote environments, forward the remote page's port or use a reachable URL—T3 Code's built-in preview browser uses its own separate session.

## Connectors, plugins and skills

Open **Connectors, plugins & skills** on a Codex instance in **Settings > Providers**
to see what Codex loads: ChatGPT connectors, plugins, MCP servers, and skills. Adding
a Codex instance ends on the same list once you are signed in.

Switch a connector or skill off to keep it out of T3 Code only. Codex and ChatGPT
keep it. The change takes effect from your next message. Codex threads share one
Codex process, so while any Codex thread is still working, the change waits until it
finishes. Plugins and MCP servers are listed but can only be turned off in Codex
itself. To manage connectors everywhere, use
**Manage on chatgpt.com**.

## Voice conversations

A Codex thread can hold a spoken conversation. You talk with
a voice model that hands coding requests to Codex and reads its answers back to
you. In a new thread, Ctrl first sends a one-line starter, or what you typed, so Codex has a
session to talk in, then connects when that turn ends.

On web and desktop, only Shift talks this way, when you pick **Codex voice** for it; other threads
use [Direct voice](./composer.md#voice).

Start or stop it with the waveform button in the composer. On web and desktop you
can also send `/voice` or press `F8`. While it runs, the strip above the composer shows whether it is
listening or speaking, with buttons to mute your microphone and stop. The command
palette offers the same actions, and **Voice: Toggle Mute** can be bound in
**Settings > Keybindings**.

Choose the voice in **Settings > Providers > Codex > Voice**. The change applies
to your next conversation.

On mobile, the conversation stops when you leave the thread or the app. The mobile
app needs an update that includes voice support.

Voice needs a microphone and permission to use it. When you open T3 Code from
another device, the page must be served over HTTPS for the browser to allow the
microphone. Live captions are not saved: the thread keeps only the requests
handed to Codex and Codex's replies.
