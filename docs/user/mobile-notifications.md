# Mobile notifications

Get push alerts, Live Activities, and home-screen widgets on iOS and Android when agents finish, fail, or need your approval or input.

## Prerequisites

- Sign in to **T3 Connect** on both your phone and host machine, or turn on [server notifications](#server-notifications-without-t3-connect) (direct/Tailscale connections alone do not deliver background push notifications).
- Enable **Publish agent activity** in **Settings → Connections** on the host.
- Enable **Device Notifications** in **Settings → Notifications** on mobile (Android requires Android 7.0+ and Google Play services).

## Live updates and widgets

- **Live progress**: Enable **Live Activity Updates** (iOS), **Agent Live Updates** (Android 16+, check **Live Update Settings** if missing), or **Ongoing Agent Activity** (older Android). Finished results stay visible for up to 15 minutes.
- **Silent live updates (Android 8+)**: Keep **Ongoing agent activity** on and disable **Agent alerts** in Android system notification settings.
- **iOS widget**: Add the **Agent Activity** widget to your Home Screen or Lock Screen (refreshes when you open T3; marks unfinished work stale after 10 minutes).

## Notes

- Ordinary alerts are muted while the mobile app is in the foreground, though viewing a thread on another device does not silence your phone.
- Force-stopping T3 Code in Android system Settings pauses push delivery until you reopen the app.

## Server notifications without T3 Connect

Your servers can alert your phone without a T3 Connect account. Turn on **Settings → Notifications → Server Notifications** in the mobile app, then choose which events alert you. By default you are alerted when an agent needs approval or asks for input; you can also turn on alerts for finished and failed runs. Every server the phone is connected to can then alert it, and the servers need no setup. Each connected server shows **Ready** once it has registered this device.

Alerts go through Ctrl's push relay. The relay sees the thread title and project name it delivers, and an address that reaches only your phone. **Reset alerts** in the same screen gives your phone a new address, so a computer you no longer use stops reaching it.

Once you answer a question, from any device, its alert is removed from your phone. iOS may delay this, and skips it while the app is force-quit. Server notifications do not drive Live Activities or ongoing activity cards.

### Using your own push keys

If you build the app yourself with your own Apple team or Firebase project, the relay cannot push to it. Give each server your keys instead:

1. On the server machine, create `push/config.json` in the server's data directory (for example `~/.t3/userdata/push/config.json`). Include whichever platforms you use:

   ```json
   {
     "apns": {
       "teamId": "ABCDE12345",
       "keyId": "XYZ9876543",
       "keyPath": "AuthKey_XYZ9876543.p8"
     },
     "fcm": { "serviceAccountPath": "firebase-service-account.json" }
   }
   ```

   The APNs key needs the Apple Push Notifications service enabled. The Firebase file is a service account key from **Project settings → Service accounts**. Relative paths are read from the `push` folder; absolute and `~/` paths also work. Changes take effect without restarting the server.

2. Set `CTRL_PUSH_RELAY_URL` to an empty value when building the app, so phones register with your servers directly.

Turning the switch off removes this device from your servers.
