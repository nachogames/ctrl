# Remote access

Drive T3 Code from your phone, browser (`app.t3.codes`), or another desktop app while your agents run on a host computer or server. The host must stay awake and running while you work.

## T3 Connect (recommended)

T3 Connect links your host to your other devices without router port-forwarding. When a device can reach the host over your LAN or Tailscale, the desktop and mobile apps connect directly instead, which is faster and allows attachments up to 2 GB. This needs no setup. On Windows, allow T3 Code when Windows Firewall asks.

- **Desktop host**: Open **Settings → Connections**, sign in, and turn on **T3 Connect**. Closing the desktop app's last window stops its local server unless you turn on **Settings → Labs → Keep running in tray** on Windows or Linux; then the app keeps running in the system tray until you choose **Quit** from the tray icon. Use the [background service](./background-service.md) for unattended access.
- **CLI / headless host**: Run `t3 up`, which asks how other devices reach the machine (Tailscale when it runs there, T3 Connect, the local network, or more than one), or name a choice for non-interactive scripts (`t3 connect`, `t3 up --tailscale`, `t3 up --connect --lan --yes`), and complete the printed sign-in link on any device. Check status with `t3 status [--json]`.
- **Other devices**: Sign in to the same T3 Connect account. Every environment on the account is added and connects by itself. To leave one out on a device, switch it off or remove it in **Settings → Connections** (**Settings → Environments** on mobile). A removed environment stays removed on that device until you add it again or sign out.

On Linux, **Keep running in tray** needs a desktop with a system tray. Without one, closing the window quits T3 Code.

While T3 Code is hidden in the tray, it can still notify you when a thread finishes or needs you. If notifications are off, choose **Turn on notifications** next to the setting.

### Add a machine without signing in on it

On the machine you want to add, run this command with a verified email address on your T3 account. Check the address carefully. Whoever owns it can approve the request and control this machine.

```sh
t3 connect --for you@example.com
```

Save the code the command prints. You can close the terminal. In the T3 Code desktop app, click the T3 Connect notification to review the request. The machine supplies its own name. Only select **Add machine** if the code matches the one you saved. The background service connects it automatically.

Closing the notification, selecting **Not now**, or rejecting a request mutes join notifications for this account on this desktop for 24 hours. Requests made during that time stay silent. To turn off these notifications, go to **Settings → General → Notifications → T3 Connect join requests**.

To review pending requests on any signed-in device, open your account menu → **T3 Connect**. Requests last up to 7 days and can expire earlier if the list fills up. If your request disappears before you approve it, run the command again and compare the new code.

Run `t3 connect request status` to check progress or `t3 connect request cancel` to withdraw the request. If setup fails after the machine uses your approval, run the command again and approve the new code.

### Name your environments

Environments use their machine's name. To rename one on every device, choose **Rename…** from its menu in **Settings → Connections** (**Settings → Environments** on mobile), run `t3 environment name "Big Box"` on the host, or set `"environmentName"` in its `userdata/settings.json`. Connected devices show the new name right away.

### Approve new devices

By default, any device signed into your T3 Connect account can connect. Turn on **Require approval for new devices** in **Settings → Connections** on the host so new devices must present a short code (valid 10 minutes) that you approve from an existing device or via `t3 auth connect-device approve <code>`. Revoke devices anytime in **Settings → Connections** or `t3 auth connect-device revoke <code>`.

### More machines with T3 Chat

Free T3 Connect accounts can link up to **3 host machines** (phones and browsers don't count). Link a paid T3 Chat account from your account menu → **T3 Chat → Link T3 Chat** to raise the limit to **10** (Pro) or **100** (Premier).

## Pair over a LAN or private network

- **Desktop host**: Open **Settings → Connections**. Under **How other devices reach this Mac**, turn on **Tailscale** or **Local network** (changing Local network restarts the desktop app), then choose **Add a device**. It shows a one-time code, a QR code, and a link that carries this machine's address, plus two switches: whether the other device shows this machine's chats and projects, and whether its agents may run work here (each task still asks for approval here). With **Tailscale sign-in** on, your own Tailscale devices connect with no code; see [Tailscale sign-in](#tailscale-sign-in).
- **CLI host**: Run `t3 up --lan` (background service) or `t3 serve --lan` (foreground), then run `t3 pair` to generate a QR code / pairing URL (`t3code://pair` opens directly in the desktop app). A pairing code is then all that keeps other devices on your network out, apart from [Tailscale sign-in](#tailscale-sign-in) for tailnet devices.
- **Receiving device**: Scan the QR code on your phone, or paste the link into **Add a machine** (**Settings → Connections** on web and desktop, **Settings → Environments** on mobile). A bare code also works with the machine's address.
- **Two computers at once**: Scan the QR from **Add a device** on one computer with the phone app, then pick the other computer under **Or connect one of your computers to it**. That computer connects within a minute while Ctrl is open on it, and connects back.
- **Connect both ways** (on by default): The other machine adds this one too once its app is open, so one pairing connects both ways, and the machine shows up once under **Connected machines**. Each connected machine has two switches: **Show its chats and projects here** and **Agents here can run work there**, which links this machine's agents to it without a second code.
- **Hosted web app (`app.t3.codes`)**: Requires an HTTPS endpoint (T3 Connect or Tailscale HTTPS). For plain HTTP on a LAN, open the direct pairing URL in a local browser or pair from the desktop/mobile app. For custom CAs on Android, install the CA certificate in Android security settings.
- **Session lifetime**: Paired devices stay signed in while active; see [Manage or revoke access](#manage-or-revoke-access) for when unused devices are signed out.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, public URL, SSH, T3 Connect). T3 Code learns LAN and Tailscale routes from any host that has T3 Connect or network access on. It reconnects over the route that worked last, then moves to a higher-priority route once that one is connected, so switching never interrupts your session. On Android, connections follow the saved order instead. Each route shows whether it answered on the last try. Reorder or add routes in **Settings → Connections** (**Add route**); on mobile, open the machine under **Settings → Environments** and choose **Edit**.

### Tailscale sign-in

On a personal tailnet, your own devices can connect to a machine with no pairing
code. Run this on each machine, as the user who should own T3 Code:

```bash
npx t3 up --tailscale
```

Plain `npx t3 up` offers Tailscale too, and picks it first when Tailscale runs
on the machine. It checks Tailscale, turns on Tailscale sign-in, installs the
[background service](./background-service.md), and prints the machine's tailnet
address with a QR code. Unless you also choose the local network, T3 Code
accepts loopback and tailnet connections and refuses LAN connections; the port
still answers on the LAN, but the connection closes before T3 Code reads it.
`--tailscale-serve` also sets up Tailscale HTTPS.

Who gets in:

- **While your tailnet policy grants `t3.codes/cap/t3code` on the machine to no
  device,** any untagged device the machine's owner has on the tailnet gets full
  access, including terminals and files. Tagged devices, devices shared in from
  another tailnet, other users, and subnet routers cannot sign in. Nothing to
  set up.
- **Once your policy grants it on the machine to any device,** the policy
  decides: a device gets the scopes its grant names, and a device without a
  grant cannot sign in, the owner's included. The machine notices a new grant
  within a minute, and at once when a granted device signs in. After you remove
  the last grant, your own untagged devices can sign in again within five
  minutes, once the machine can read every device on your tailnet. The machine
  sees grants through the devices they name, so the same happens when every
  granted device leaves your tailnet; `--require-grant` keeps your untagged devices
  out.
- **To require a grant before you write one,** run `t3 up --require-grant` or
  `t3 tailscale require-grant on`. `t3 tailscale require-grant` shows which rule
  applies and why; `off` undoes `on`, but not your policy.

Browsers still need a pairing code. Removing a device from your tailnet,
changing or removing its grant, or blocking it ends its sessions within about
30 seconds; after a change, the device signs in again with its new scopes. If
Tailscale cannot read a device on your tailnet, the machine cannot tell whether
your policy grants T3 Code. It reuses its last full check for up to five
minutes, then lets in only granted devices until it can tell. Right after it
starts, it has no check to reuse. On that machine, `t3 tailscale require-grant`
shows why. A refused
device shows the grant to add, for that device and this machine only. It names
both by Tailscale address, so remove it when either leaves the tailnet: Tailscale
can give that address to a new device.

A grant goes in the `grants` section of your tailnet policy. This one lets your
devices sign in to machines tagged `tag:t3-box`:

```json
"grants": [{
  "src": ["you@example.com"],
  "dst": ["tag:t3-box"],
  "ip":  ["tcp:3774"],
  "app": { "t3.codes/cap/t3code": [{ "scopes": ["standard"] }] }
}]
```

`"standard"` includes agents and terminals, so a device with it can do anything
the T3 Code user can do on that machine. It leaves out T3 Code's own access
settings (pairing codes, sessions, blocks) and the T3 Connect link; `"admin"`
adds those. `"read"` can view threads, terminals, and files but not change them,
and is the only preset with no shell. You can also list single scopes, such as `"orchestration:read"`.
A device that matches several grants gets all of their scopes. The `ip` line lets
the device reach the port when your policy does not already allow it. Subnet
routers never sign in, grant or not, because traffic they forward could arrive as
them. A grant does cover VMs and containers that a granted machine NATs onto the
tailnet, since they reach T3 Code as that machine.

To connect from the desktop or mobile app, with Tailscale on:

- **Desktop:** do nothing. The app finds the machines on your tailnet that offer
  sign-in and adds them. It skips another user's untagged machine and one shared in
  from another tailnet, so if a grant lets you into one, type its name in **Add
  a machine**.
- **Phone:** scan the QR code from `t3 up`, or type the machine's name, MagicDNS
  name, or `100.x` address in **Add environment** and leave the code empty. After
  that, the phone asks the machines it is connected to for the others and adds
  them.

A machine you remove stays removed; add it again by name to bring it back. If a
machine you already have answers at a new address, the app warns you instead of
adding it. When this device is off Tailscale, its machines stay saved and
reconnect when Tailscale is back.

To let your phone reach your laptop the same way, turn on **Tailscale sign-in** in
**Settings → Connections**. The app restarts and listens on your tailnet at
port 3774; unless **Local network** is on, it still refuses LAN connections. If
that port is in use, Settings shows the port it uses, and other devices add the
laptop by name with that port.

To cut off one device on one machine, open **Settings → Connections** on a
device that can manage access there, and **Block** it under **Tailscale devices
on <machine>**. On that machine itself, the list is under **Who can use this
Mac**. A device can manage access when its scopes include `access:write` and
`orchestration:read`: one paired with a default `t3 pair` code, one whose grant
includes `admin`, or your own devices while your policy grants none and
`--require-grant` is off.

A blocked device's Tailscale sessions on that machine end now, and **Unblock**
undoes it. Sessions it made with a pairing code stay until you revoke them in
**Settings → Connections** there. A browser preview or device screen it
already has open keeps working, clicks and typing included, until it closes. A
device that rejoins Tailscale gets a new ID, so block it again or remove it from
your tailnet.

To turn Tailscale sign-in off, run `t3 up --no-tailscale` for the background
service, or turn it off in **Settings → Connections** in the desktop app.
Either restarts and ends every Tailscale session and unused Tailscale sign-in
code. A server you started by hand keeps its access until you stop it.

On an untagged machine the owner is its own Tailscale user. On a tagged machine,
`t3 up` asks for the owner's login, or takes `--owner <login>`; with
`--require-grant` it needs no owner. Without grants, agents on any of your
untagged machines, including their containers and VMs, can sign in to your other
machines. Require grants, or tag the machines that run agents, to stop that.

`t3 up` writes these settings to `service.env`. Use them with `t3 serve` as flags
too:

| `service.env`                   | Flag                     | Meaning                                        |
| ------------------------------- | ------------------------ | ---------------------------------------------- |
| `T3CODE_TAILSCALE_SIGN_IN=true` | `--tailscale-sign-in`    | Tailscale devices sign in with no code         |
| `T3CODE_LAN=true`               | `--lan`                  | Also accept connections from the local network |
| `T3CODE_TAILSCALE_OWNER=<id>`   | `--tailscale-owner <id>` | Owner's Tailscale user ID on a tagged host     |

With Tailscale sign-in on and the local network off, T3 Code listens only on
loopback and this machine's Tailscale addresses, so the local network cannot
reach the port.

Tailscale sign-in needs Tailscale 1.80 or newer on the machine and a Tailscale
IPv4 address, and does not work with userspace networking, which is common in LXC
and other containers; `t3 up` tells you when it finds any of these.

Routes T3 Code finds for a machine you added through T3 Connect still sign in through T3 Connect, so they stop working within an hour if T3 Connect is unreachable. To make one independent, choose **Pair directly** on that route while you are connected through T3 Connect. The button appears only when the machine runs a T3 Code version that supports it; update the machine if you don't see it. The host then lists this device under **Settings → Connections** like any paired device, and you can revoke it there. Signing out of T3 Connect, or switching accounts, removes these routes from the device.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Turn on **Tailscale** under **How other devices reach this Mac** in **Settings → Connections**. It shows **Working** once Tailscale Serve answers as this machine, even when Serve was set up outside the app.
- **CLI**: Run `t3 serve --tailscale-serve` or `t3 pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Tailscale troubleshooting

When a Tailscale route fails, the machine's row in **Settings → Connections** says
why, using what the host last reported about its own Tailscale: signed out, off,
waiting for approval, or a node key that has expired or expires soon. The desktop
app also checks Tailscale on this device and whether the host is online on your
tailnet. Online only means the host is connected to Tailscale, not that this
device can reach it.

On the host, run:

```bash
t3 tailscale status
```

It prints the same facts with a fix for each. Add `--json` for scripts.

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Connections → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Machines that are often offline

T3 Code learns which machines stay online. A machine that is online less than 22 hours on most days, such as a laptop, counts as often offline after two days of use. While another machine is connected or connecting, mobile loads without waiting for it and does not report it as failing to connect. Load balancing picks it only when no other machine can take the thread, also while it is online. There is no setting.

## Desktop-managed SSH

In the desktop app, open **Settings → Connections → Add a machine → SSH** and enter a host or SSH alias (e.g. `user@example.com`). T3 Code downloads its runtime to `~/.t3/runtime` on the Linux or Apple Silicon macOS host, starts or reuses a server, and manages port forwarding automatically.

- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Connections** or `t3 auth session revoke <id>`.
- If you open the T3 Code app on the host itself while a server started over SSH uses the host's default T3 home, the app stops that server and uses the home, and the SSH environment reconnects to the app's server. This interrupts work running on that server. A server from a newer T3 Code version is left running, and the app explains how to stop it.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote environment load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the thread's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Connections → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: T3 Code lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `T3CODE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo t3 browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the T3 server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `T3CODE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Link another environment

Link two T3 Code machines so agents on one can launch, message, delegate to, and manage threads on the other.

1. On the source machine, open **Settings → Connections** and turn on **Agents here can run work there** on the other machine's row; for a machine you have not added, use **Add a machine** with that switch on (turn off **Show its chats and projects here** if you only want agents there). You can also switch **Connected machines** to **Map** and drag from one machine's `+` to another, or run `t3 environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking. Update both machines first: older versions refuse links unless **Settings → Labs → Linked environments** is on (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`).
2. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Connections** or **Forget**.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card.
- **Plain HTTP on a LAN**: A link can use a machine's plain `http://` IP address in a private range (`10.x`, `172.16–31.x`, `192.168.x`) when it is the only kind of address offered. If you also offer an HTTPS, Tailscale, or T3 Connect address, as picking a machine from the list does when it has one, the link uses only that and never falls back to plain HTTP. Forget an existing encrypted link before switching to plain HTTP. Plain HTTP to any other address or hostname is refused, except loopback and Tailscale addresses. If the server sends its requests through a proxy, add the exact LAN address to `NO_PROXY` (ranges like `192.168.0.0/16` don't work). Otherwise the link's credentials pass through the proxy unencrypted.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

A thread can move to a linked machine with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another machine** from the thread's menu or the command palette (the thread's long-press menu on mobile), then pick the machine. The thread has to be idle.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the thread lets you pick the machine and confirm, or decline. Once you accept, the agent finishes its reply, then the thread moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a machine this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

A **No project** thread continues in its own new folder under **No project** on the other machine. Update T3 Code on both machines first. The folder can contain up to 10,000 files and folders and must fit in a 50 MiB transfer. Files excluded by `.gitignore`, `.env` files and their variants, and `node_modules` stay behind. The move stops if the folder contains links, special files, nested Git repositories, or names with colons or backslashes. If the other machine treats two names as the same file, the move also stops. In both cases the original thread stays active.

A Git checkout continues in a new worktree of the project with the same repository. After either kind of move, the copy here becomes read-only with a way to open it there.

If the thread's branch is already checked out on the other machine, that checkout is left alone and the new worktree starts without a branch, on the thread's commit. Scheduled tasks that send to the thread stay on this machine and turn off the next time they run, so create them again on the other machine. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Review comments, terminal excerpts and page annotations come along when T3 Code is up to date on both machines. Submodules are checked out on the other machine from their remotes according to its worktree submodule setting (a move with uncommitted submodule or parent gitlink changes is refused if that setting is **Skip**—commit the parent gitlink change or choose another submodule setting on the other machine), so commit and push any changes inside a submodule first; run `git submodule init -- <path>` there if you later run Git submodule commands in the moved worktree.

If the other machine's branch is not checked out there and has commits this one lacks, the move is refused and nothing changes on either side. Outside **No project**, the thread's folder must be a Git repository with at least one commit.

Update T3 Code on both machines before moving a thread with Git LFS files or subagent branches. Stage any renames, copies or deletions of LFS files before moving. Commit and push new or changed LFS content first. LFS files inside a submodule cannot move.

Git LFS files arrive as pointers. To download their contents, the other machine needs Git LFS installed and a trusted LFS endpoint. If the agent cannot verify the endpoint, it will ask you to confirm it before downloading.

Let subagents finish or stop them before moving. Their threads stay on the original machine. The conversation brings their tasks and last reports, with shorter summaries for older tasks when space is limited.

If a subagent’s separate checkout has only pushed commits that the thread’s branch lacks, the report gives the remote commit. Unpushed work travels as a branch named `t3code/moved/…`. Its last commit includes any uncommitted changes. If the staged version differed, the preceding commit preserves it. These branches travel with the thread on later moves. The report lists work left behind, for example when a checkout contains unpushed LFS files or the bundle would exceed 50 MB.

If the other machine has one of these subagent branches checked out at a different commit, the move is refused. Switch that worktree to another branch before you try again.

Over a link with less than full access, the thread arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other threads there or use that machine's links. Moving it from an app that is also connected to the other machine lifts this. Otherwise open the thread there and choose **Make it a normal thread**.

## Manage or revoke access

Manage pairing links and signed-in devices in **Settings → Connections** or via `t3 auth --help`. **Sign out** on a device removes its access; **Sign out all other devices** is in the section's menu. A device that signed in through Tailscale signs in again at once, so to keep it out, block it or turn [Tailscale sign-in](#tailscale-sign-in) off. Removing its grant works too, but removing the last grant lets your untagged devices back in unless grants are required or the machine is tagged with no owner.

A device that paired with a link stays signed in while you use it. It is signed out once it goes unused for 90 days, or 30 if you choose that under **Sign devices out when unused for**. A device within a week of that shows the date it signs out. To set a different limit, start the server with `T3CODE_PAIRING_SESSION_TTL`, such as `14d`. A device that was signed out shows **Signed out** in its Environments list; enter a new pairing code there and choose **Pair again**.

The page covers every environment at once. It lists each client once, with when it last connected to each environment, followed by the pairing links still open. Pick one environment at the top on web and desktop, or in the filter on mobile, to see only that one; on web and desktop this also shows what belongs to that computer, such as network access and its MCP address.

The switches below, such as **Require approval** and the managed tunnel, change every environment shown that allows it. A switch is off and says "Mixed" while environments differ; turning it on turns it on everywhere. Most phones can turn a tunnel off but not on again, so the app asks first.

Open a device to revoke it on every environment shown that lists it and that you can manage. **Sign out all other clients** signs out every client except this one, ends unused pairing links, and breaks the links other machines have to these environments. The app names any environment where a client may still have access, so you can try again there. Clients that only look alike stay separate sessions, because T3 Code can't tell whether they are the same device. If a device you revoke is also listed as a separate client, revoke that one too.

- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `t3 pair`, `t3 auth pairing create`, or `t3 auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`, `relay:configure`). Re-pair with a fresh link to change an existing client's scopes.
- **Deregister from T3 Connect**: Open your account menu → **T3 Connect → Deregister** (or `t3 connect unlink` / `t3 connect logout` on CLI hosts). Your other devices drop it the next time they check your account, and keep any connection you added another way. Restarting the machine does not add it back: link it again to do that. Idle tunnels are automatically cleaned up after 5–10 minutes offline and recreated on reconnect (hosts on older versions offline for 7+ days need an update first).
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Settings → Connections → Local environment** in the desktop app to run with no local server, WSL backend, or incoming connections while continuing to drive remote hosts (if a local background service uses the same T3 home, **Open in** still works locally).

## Troubleshooting

See [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections.
