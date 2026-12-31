# Remote access

On the host, [install and sign in to an agent](./install.md#providers) and keep the computer awake. Install the [mobile app](./install.md#mobile-app), use [app.t3.codes](https://app.t3.codes) or open T3 Code on another desktop.

Web and desktop manage all of this in **Settings → Connections**. On mobile it is **Settings → Environments**.

## T3 Connect

1. On the host, sign in under **Settings → Connections** and enable **T3 Connect**. On a server run `t3 up` as your normal user. It asks how other devices reach the machine: Tailscale (offered first when it runs there), T3 Connect, the local network, or more than one. For scripts name a choice (`t3 connect`, `t3 up --tailscale`, `t3 up --connect --lan --yes`). Follow the printed sign-in link on any device. Verify with `t3 status`.
2. Sign in to the same account on the other device. Every environment on the account is added and connects by itself. If it fails, open [Details](./t3-connect-troubleshooting.md). To leave one out on a device, switch it off or remove it; it stays removed until you add it again or sign out.
3. Keep the desktop app open or install the [background service](./background-service.md) for unattended use. On Windows and Linux with a system tray, **Settings → Labs → Keep running in tray** lets you close the last window.

### Add a machine without signing in on it

Run `t3 connect --for you@example.com` on the new host. **Verify the address first. Its owner can take control of this machine.** In your signed-in account menu → **T3 Connect**, compare the code with the terminal before choosing **Add machine**. Use `t3 connect request status` or `t3 connect request cancel`. Repeat if expired.

Rename a host with **Rename…** in **Settings → Connections** or run `t3 environment name "Big Box"`.

### Approve new devices

By default any device signed into your account can connect. Enable **Require approval for new devices** in **Settings → Connections**. Approve the code within ten minutes from an existing device or run `t3 auth connect-device approve <code>` on the host.

### More machines with T3 Chat

Free T3 Connect accounts can link up to **3 host machines** (phones and browsers don't count). Link a paid T3 Chat account from your account menu → **T3 Chat → Link T3 Chat** to raise the limit to **10** (Pro) or **100** (Premier).

## Pair over a LAN or private network

No account required. Only use plain HTTP on a trusted network. **Keep pairing links and codes private.**

1. On desktop open **Settings → Connections**. Under **How other devices reach this Mac**, turn on **Tailscale** or **Local network** (changing Local network restarts the app), then choose **Add a device**. It shows a one-time code, a QR code and a link, plus two switches: whether the other device shows this machine's chats and projects, and whether its agents may run work here. On a CLI host use `t3 up --lan` or `t3 serve --lan` in the foreground, then `t3 pair`.
2. On the phone scan the QR code, or paste the link into **Add a machine** on another computer. A bare code works with the machine's address. For plain HTTP use the direct URL since [app.t3.codes](https://app.t3.codes) needs HTTPS.
3. **Connect both ways** (on by default) makes the other machine add this one too once its app is open. Each machine under **Connected machines** has **Show its chats and projects here** and **Agents here can run work there**.
4. To pair two computers at once, scan **Add a device** on one with the phone, then pick the other under **Or connect one of your computers to it**. It connects within a minute while Ctrl is open on it.

Paired devices stay signed in while you use them; see [Manage or revoke access](#manage-or-revoke-access). For a lost link, revoke it and any unknown sessions before making another. With [Tailscale sign-in](#tailscale-sign-in), your own tailnet devices need no code.

### Reach one machine several ways

Desktop and mobile prefer direct LAN or Tailscale routes when reachable. **Even with T3 Connect, an automatic LAN route can use unencrypted HTTP.** On untrusted networks, turn off **Local network** or [bind the background service to loopback](./background-service.md#local-network-access).

On a trusted network, allow T3 Code through Windows Firewall if prompted. Use **Add route** or reorder routes in **Settings → Connections** (on mobile open the machine and choose **Edit**). Each route shows whether it answered on the last try. Android follows the saved order; other clients reconnect over the last working route first. A route discovered through Connect still depends on that login. Choose **Pair directly** while connected for independent authentication. Signing out or switching accounts removes Connect routes from this device.

### Tailscale sign-in

On a personal tailnet your own devices can connect with no pairing code. Run `npx t3 up --tailscale` on each machine as the user who should own T3 Code. It checks Tailscale, turns on sign-in, installs the [background service](./background-service.md) and prints the tailnet address with a QR code. `--tailscale-serve` also sets up Tailscale HTTPS. Unless you also choose the local network, T3 Code listens only on loopback and the machine's Tailscale addresses.

On a laptop running the desktop app, turn on **Tailscale sign-in** in **Settings → Connections**. The app restarts and listens on your tailnet at port 3774 (Settings shows another port if that one is taken).

**Who gets in:**

- **While your tailnet policy grants `t3.codes/cap/t3code` on the machine to no device**, any untagged device the machine's owner has on the tailnet gets full access, including terminals and files. Tagged devices, devices shared from another tailnet, other users and subnet routers can't sign in.
- **Once a grant names the machine**, the policy decides. A device gets the scopes its grant names; a device without one can't sign in, the owner's included. Removing the last grant lets your untagged devices back in within five minutes.
- **To require a grant before writing one**, run `t3 up --require-grant` or `t3 tailscale require-grant on`. `t3 tailscale require-grant` shows which rule applies and why.

**Without grants, agents on any of your untagged machines, including their containers and VMs, can sign in to your other machines.** Require grants or tag the machines that run agents to stop that. On a tagged machine, `t3 up` asks for the owner's login (`--owner <login>`) unless grants are required.

Add a grant to your tailnet policy's `grants` section:

```json
"grants": [{
  "src": ["you@example.com"],
  "dst": ["tag:t3-box"],
  "ip":  ["tcp:3774"],
  "app": { "t3.codes/cap/t3code": [{ "scopes": ["standard"] }] }
}]
```

`"standard"` includes agents and terminals but not access settings or the T3 Connect link; `"admin"` adds those. `"read"` views threads, terminals and files and has no shell. You can also list single scopes such as `"orchestration:read"`. A refused device shows the grant to add.

To connect, keep Tailscale on. The desktop app finds machines on your tailnet that offer sign-in and adds them; type a name in **Add a machine** for another user's or a shared machine. On the phone, scan the QR code from `t3 up` or enter the machine's name or `100.x` address with no code. Removed machines stay removed until you add them again.

Removing a device from your tailnet, changing its grant or blocking it ends its sessions within about 30 seconds. To block one device, choose **Block** under **Tailscale devices on <machine>** (on the machine itself, **Who can use this Mac**). Sessions it made with a pairing code stay until you revoke them. Browsers still need a pairing code.

To turn it off, run `t3 up --no-tailscale` or switch it off in **Settings → Connections**. This restarts the server and ends every Tailscale session.

| `service.env`                   | Flag                     | Meaning                                        |
| ------------------------------- | ------------------------ | ---------------------------------------------- |
| `T3CODE_TAILSCALE_SIGN_IN=true` | `--tailscale-sign-in`    | Tailscale devices sign in with no code         |
| `T3CODE_LAN=true`               | `--lan`                  | Also accept connections from the local network |
| `T3CODE_TAILSCALE_OWNER=<id>`   | `--tailscale-owner <id>` | Owner's Tailscale user ID on a tagged host     |

Requires Tailscale 1.80 or newer and a Tailscale IPv4 address. It doesn't work with userspace networking, common in LXC and other containers. `t3 up` tells you when it finds any of these.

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

## Desktop-managed SSH

Choose **Settings → Connections → Add a machine → SSH** and enter a host or SSH alias. For Duo or 2FA on macOS/Linux enable SSH `ControlMaster` and connect from a terminal first.

- On Linux x64/arm64 or Apple silicon macOS, the host downloads its runtime using `curl` or `wget` and `tar`. Without internet, preinstall the exact `t3` version requested on the host's `PATH` or use a previously cached matching release. Check `ssh user@host 'sh -lc "t3 --version; command -v claude codex"'`.
- Opening desktop on the host can replace the SSH server using the same T3 home and interrupt work. Revoke sessions under **Settings → Connections**.

## Browser on a remote environment

On desktop use **Servers** or **Forwarded ports** in the command palette to forward a remote port to localhost. On mobile long-press a localhost link or choose **Open on this device**. Turning off **Settings → Connections → Preview tunnel** on the host disables both. Streamed tabs still work.

### Browser host setup

The first streamed tab downloads about 120 MB of Chromium. On minimal Linux or Ubuntu 23.10+, run `sudo t3 browser setup` once to install libraries, fonts and the sandbox profile. Run T3 Code itself as a regular user.

## Link another environment

To let agents work across machines, turn on **Agents here can run work there** on the other machine's row in **Settings → Connections**. For a machine you haven't added, use **Add a machine** with that switch on. You can also drag between machines on the **Map** view or run `t3 environment link <address> --pairing-code <code> --access <mode>`. Links are one-way unless you choose **Also link … back**. They don't chain and expire after 30 idle days.

The link and thread permissions both limit access. Below Full access, agents can modify only threads they start and skip project setup scripts. Prefer HTTPS or Tailscale. For a private LAN IP over plain HTTP, put the exact IP in `NO_PROXY` to keep credentials out of proxies. An encrypted link won't fall back to plain HTTP.

### Read a linked machine's threads

Open a remote thread link to follow it read-only. Choose **Connect to interact** for files or actions.

### Continue a thread on another machine

Update both machines. Finish or stop subagents. On an idle thread choose **Continue on another machine** from the menu (long-press on mobile), select the destination and confirm. Choose **Add project and move** to clone a missing project.

The original becomes read-only. Recent messages travel with the thread. Recreate scheduled tasks on the destination.

- **Git** needs a commit. A new worktree receives unpushed commits, edits and new files. Ignored files stay behind. Push first for transfers over 50 MB. An already checked-out branch gives you a detached checkout. A divergent destination branch can block the move.
- Commit and push submodule edits and changed Git LFS content first. Commit parent gitlink changes or avoid **Skip** on the destination. Stage LFS renames, copies and deletions. LFS files arrive as pointers and need Git LFS and a trusted endpoint. LFS inside submodules can't move.
- **No project** allows 10,000 entries and 50 MiB. Ignored files, `.env` variants and `node_modules` stay behind. Links, nested repositories, special files and incompatible names can block transfer.
- Subagent threads stay behind. Check the report for leftover work and `t3code/moved/…` branches. If limited by the link, open the destination and choose **Make it a normal thread** to lift those restrictions.

## Manage or revoke access

In **Settings → Connections** filter to the intended host first. Changes can affect every displayed environment. Revoke unused links and each session for a lost device. **Sign out** removes one device. **Sign out all other clients** also ends unused pairing links and incoming machine links. A device that signed in through Tailscale signs in again at once, so [block it](#tailscale-sign-in) instead.

A paired device stays signed in while you use it and is signed out after 90 unused days, or 30 if you choose that under **Sign devices out when unused for**. Set `T3CODE_PAIRING_SESSION_TTL` (such as `14d`) on the server for another limit. A device within a week of that shows the date. A signed-out device shows **Signed out**; enter a new code there and choose **Pair again**.

Use `t3 pair --scope orchestration:read` to limit access. Repeat `--scope` for additional permissions. Re-pair to change them. **Account → T3 Connect → Deregister** or `t3 connect unlink` removes the host from Connect. Separately paired devices retain access.

For remote-only desktop use, disable **Settings → Connections → Local environment**.

## Guest links

Enable **Settings → Labs → Guest links** and T3 Connect on the online host. Choose **Share with guest** in the thread menu. The link works in one browser for 24 hours without sign-in.

**Guests see messages, files, reasoning and command output.** They can't browse the workspace or answer approvals. Review each proposed message and attachment before choosing **Send** (runs with the thread's permissions) or **Dismiss**. Choose **Stop sharing** in the thread or **Settings → Connections → Shared threads** to revoke.

## Mobile notifications

Sign in to Connect on the phone and each host, or use [server notifications](#server-notifications-without-t3-connect). Direct pairing alone doesn't deliver push alerts. Enable **Settings → Connections → Publish agent activity** on each host (shares titles, models and status with the relay) and **Settings → Notifications → Device Notifications** on the phone.

Ordinary alerts are muted in the foreground. Android needs Google Play services. Reopen after a force-stop and check system **Agent alerts**. Enable **Live Activity Updates** on iOS, **Agent Live Updates** on Android 16+ or **Ongoing Agent Activity** on older Android.

### Server notifications without T3 Connect

Turn on **Settings → Notifications → Server Notifications** in the mobile app and choose which events alert you (approvals and questions by default, finished and failed runs optionally). Every connected server can then alert the phone with no setup; each shows **Ready** once it has registered the device. Answering a question on any device removes its alert. These don't drive Live Activities.

Alerts go through Ctrl's push relay, which sees the thread title and project name it delivers. **Reset alerts** gives the phone a new address so computers you no longer use stop reaching it. Turning the switch off removes the device from your servers.

If you build the app with your own Apple team or Firebase project, give each server your keys in `push/config.json` in its data directory (for example `~/.t3/userdata/push/config.json`) and build the app with an empty `CTRL_PUSH_RELAY_URL`:

```json
{
  "apns": { "teamId": "ABCDE12345", "keyId": "XYZ9876543", "keyPath": "AuthKey_XYZ9876543.p8" },
  "fcm": { "serviceAccountPath": "firebase-service-account.json" }
}
```

Relative paths are read from the `push` folder. Changes apply without a restart.
