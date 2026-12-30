# PWA push notifications

Self-contained Web Push notifications for DeepSeek Harness. The Host generates VAPID keys, stores browser subscriptions in its credentials store, and sends encrypted Web Push messages with Node crypto. The browser uses the Web app's existing PWA manifest and root Service Worker (`/sw.js`), so notifications arrive on a mobile PWA while the app is closed or the device is locked.

The plugin notifies for:

- a main-agent interval reaching `idle`, meaning all queued turns have finished;
- a pending approval or user-question request;
- completed turns and pending input on remote hosts managed by [Multi-host hub](../multi-host-hub/README.md).

Subagent Sessions (`origin === 'subagent'`) are excluded from both local and remote notifications.

## Install

Install from the custom plugin index, or use **Plugins → Add plugin** with the absolute path to this directory. The bundle disables the shipped `ui-session-notifications` row so the two implementations cannot send duplicate alerts. If the fork removes that row entirely, the override is ignored.

The plugin has no runtime dependencies. The browser side uses the Web app's existing Service Worker and manifest, which are independent of the notification plugin.

## Use

1. Open the Web UI over HTTPS and install it as a PWA on the mobile device. On iOS 16.4 or later, add it to the Home Screen.
2. Open **Settings → General → Notifications** and turn on **Session notifications**, then allow browser notifications.
3. The row reports whether background push is active, how many devices are subscribed, and how many remote hosts are covered. **Send test notification** sends a test to every subscribed device.
4. Leave the page open once so the browser can create its PushManager subscription. After that, the Host sends notifications without the page being open.

## How it works

The Host exposes four owner-only routes under `/api/pwa-push`: `info` returns the VAPID public key and coverage, `subscribe` and `unsubscribe` maintain subscriptions, and `test` sends a test. VAPID keys and subscriptions are stored as credentials records under `pwa-push/vapid` and `pwa-push/sub-*`. The sender implements RFC 8030/8291/8292 with Node crypto, removes subscriptions that the push service reports as `404` or `410`, and never logs endpoints, keys, titles, or payloads.

The browser registers the root Service Worker, subscribes with the Host VAPID key, and stores its enablement preference under `dsh.pwa-push.enabled.v1`. It also answers the root worker's foreground-Session query so a notification is suppressed when the affected Session is visible and focused, and it opens local or virtual `mhh:<hostId>:<sessionId>` Sessions when a notification is selected.

On a hub, the plugin uses the `multiHostHub` service to observe remote turn completions through `onSessionCompleted` and pending approval/question requests through a server-side `$events` watcher per host. The hub sends those notifications through its own subscription using virtual Session ids, so remote hosts do not need this plugin and notification clicks open the remote Session in the hub. The watcher observes requests without answering them; an open browser can still answer the pending request normally.

## Requirements and limits

- The Host that owns the subscription must be running. Web Push itself works while the browser app is closed, but a stopped Host sends nothing.
- Browsers require HTTPS and a user gesture for the notification permission. iOS requires iOS 16.4 or later and a Home Screen web app.
- A remote host must be registered in Multi-host hub and must be reachable by the hub. Turn completion notifications come from the hub's status monitor. Input notifications are best-effort: when an open browser's `$events` stream answers a request first, the hub watcher does not see it, and the in-app prompt handles it.
- Pending input requests observed by the hub are left unanswered so the agent stays paused until the user opens the app and answers. If the request is cancelled or answered, the pending notification timer is cancelled.
- Notification text is limited to the Session title and a localized event description; conversation content is not sent.
- If the browser rotates a push subscription while the page is closed, the new endpoint is registered with the Host on the next page visit. The old endpoint is pruned when the push service reports it as gone.
