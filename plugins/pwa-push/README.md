# PWA push notifications

Self-contained Web Push notifications for DeepSeek Harness. The Host generates VAPID keys, stores browser subscriptions in its credentials store, and sends encrypted Web Push messages with Node crypto. The plugin ships and serves its own Service Worker at `/api/pwa-push/sw.js` with scope `/api/pwa-push/`, so notifications are displayed while the app is closed or the device is locked without changing the Web app's root Service Worker.

The plugin notifies for:

- a local main agent becoming `idle` after running, once for the whole interval;
- a pending approval or user-question request;
- each completed turn and pending input on remote hosts managed by [Multi-host hub](../multi-host-hub/README.md).

Subagent Sessions (`origin === 'subagent'`) are excluded from both local and remote notifications. Turn ends whose reason is `aborted`, `blocked`, `interrupted`, or `forked` do not notify; only an `error` turn is reported as failed.

## Install

Install from the custom plugin index, or use **Plugins → Add plugin** with the absolute path to this directory. The bundle disables the shipped `ui-session-notifications` row so the two implementations cannot send duplicate alerts. If the fork removes that row entirely, the override is ignored.

The plugin has no runtime dependencies. The Host serves the plugin's own Service Worker script, and the Web app's root Service Worker and manifest stay untouched.

## Use

1. Open the Web UI over HTTPS and install it as a PWA on the mobile device. On iOS 16.4 or later, add it to the Home Screen.
2. Open **Settings → General → Notifications** and turn on **Session notifications**, then allow browser notifications. Notifications are opt-in: the preference starts off, and nothing subscribes until the switch is turned on.
3. The row reports whether background push is active, how many devices are subscribed, and how many remote hosts are covered. **Send test notification** sends a test to every subscribed device and reports whether it was sent, reached only some devices, had no subscribed devices, or failed.
4. Leave the page open once so the browser can create its PushManager subscription on the plugin's Service Worker. After that, the Host sends notifications without the page being open.

## How it works

The Host exposes five owner-only routes under `/api/pwa-push`: `info` returns the VAPID public key and coverage, `subscribe` and `unsubscribe` maintain subscriptions, `test` sends a test and returns how many subscriptions were sent to out of the total, and `sw.js` serves the plugin's Service Worker script with `no-store`. VAPID keys and subscriptions are stored as credentials records under `pwa-push/vapid` and `pwa-push/sub-*`. The sender implements RFC 8030/8291/8292 with Node crypto, removes subscriptions that the push service reports as `404` or `410`, and never logs endpoints, keys, titles, or payloads.

The browser registers `/api/pwa-push/sw.js` at scope `/api/pwa-push/` and creates its push subscription on that registration with the Host VAPID key. The plugin's Service Worker handles `install`, `activate`, `push`, `notificationclick`, and `pushsubscriptionchange`; it has no `fetch` handler and no cache logic. On `push` it shows a notification tagged per Session, unless a same-origin window confirms over a MessagePort (with a bounded timeout) that it is visible, focused, and currently showing that Session; no answer shows the notification. On click it closes the notification, focuses the focused or first same-origin window, and posts the Session id to that page; without an open window it opens the app with `#session=<id>` so the Session opens after load. Test notifications focus the app without opening a Session. When the browser rotates a push subscription while the page is closed, the Service Worker resubscribes with the old VAPID key and notifies open windows to resync the Host; otherwise the next page visit resyncs it.

The page stores the enablement preference under `dsh.pwa-push.enabled.v1`; an absent value or anything other than `1` means off. Turning the switch off removes the browser subscription and the Host record even when the Host is unreachable. On the first successful `info` response per VAPID public key in a page session, the client migrates legacy state: it unregisters old registrations under `/api/pwa-push/` (removing their subscriptions first), and when the root registration's subscription uses the current Host VAPID key, it removes that subscription from the browser and the Host while leaving the root registration itself intact. The root app Service Worker is never modified or unregistered.

On a hub, the plugin uses the `multiHostHub` service to observe remote turn completions through `onSessionCompleted` and pending approval/question requests through a server-side `$events` watcher per host. The hub sends those notifications through its own subscription using virtual Session ids, so remote hosts do not need this plugin and notification clicks open the remote Session in the hub. Remote turn completions notify for each completed turn reported by the hub, while local notifications fire once when the main agent becomes idle. The watcher observes requests without answering them; an open browser can still answer the pending request normally.

## Requirements and limits

- The Host that owns the subscription must be running. Web Push itself works while the browser app is closed, but a stopped Host sends nothing.
- Browsers require HTTPS and a user gesture for the notification permission. iOS requires iOS 16.4 or later and a Home Screen web app.
- A remote host must be registered in Multi-host hub and must be reachable by the hub. Turn completion notifications come from the hub's status monitor, one per completed turn. Input notifications are best-effort: when an open browser's `$events` stream answers a request first, the hub watcher does not see it, and the in-app prompt handles it.
- Pending input requests observed by the hub are left unanswered so the agent stays paused until the user opens the app and answers. If the request is cancelled or answered, the pending notification timer is cancelled.
- Notification text is limited to the Session title and a localized event description; conversation content is not sent.
- If the browser rotates a push subscription while the page is closed, the new endpoint is registered with the Host on the next page visit, or immediately when an open page receives the Service Worker's resync message. The old endpoint is pruned when the push service reports it as gone.
- Notifications are opt-in. While the switch is off, the client removes the browser subscription and the Host record on its next sync, so no notifications are delivered.
- Push display depends on the plugin's Service Worker at `/api/pwa-push/sw.js`; the app's root Service Worker is untouched and does not handle push.
