# Multi-host hub

Registers several DSH hosts in one place and integrates their remote workspaces and sessions into the left sidebar workspace list. Hosts are managed in the **Multi-host hub** page reached from the left sidebar.

## Install

Install from the [custom plugin index](https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json) or with **Plugins → Add plugin** using the absolute path to this directory. The plugin installs as two Loader rows: the root row `@ojii3/dsh-plugin-multi-host-hub` provides the hub core and UI, and the `@ojii3/dsh-plugin-multi-host-hub/transport` subpath row provides the transport relay and script injection. With the transport row enabled, the built-in sidebar workspace list is used directly and fed remote workspaces and sessions through the transport router; with it disabled, the plugin registers a fallback combined `sidebar.workspaces` list and remote session panel. Enabling or disabling the transport row takes effect on the next page load; a page that still has the transport marker after the relay routes are gone shows a reload prompt on the Multi-host hub page instead of switching to the fallback dynamically. Removing the plugin removes these registrations and restores the built-in workspace list.

## Use

1. Open **Multi-host hub** in the left sidebar to manage hosts.
2. For each host behind Cloudflare Access, enable Managed OAuth on its Access application and allow the hub callback URL as a redirect URI as described in [Cloudflare Access setup](#cloudflare-access-setup).
3. Add a host with its display name, base URL, and either the DSH token or the host's sign-in URL. A sign-in URL must carry one `token` query parameter; when the URL field is empty, its base URL is filled in automatically, and when both are given they must match. Both the host root and its `/connect` endpoint are accepted; a trailing `/connect` path segment is removed to derive the base URL, so a host mounted at `/connect` itself is treated as the host root. Legacy records created with the older combined token field still load their DSH token, and legacy records whose DSH token field stores a sign-in URL load the bare token and its base URL; a stored Cloudflare Access service token pair is accepted and ignored.
4. For a host that reports Cloudflare Access sign-in is required, select **Sign in with Cloudflare Access** on the Hosts page. The browser opens the Access sign-in page; after sign-in, the hub stores the OAuth tokens in this host's credentials store and refreshes the access token automatically. The DSH token and OAuth tokens never return to the browser. A pending sign-in is stored with the host's credentials record, so it survives a plugin reload or DSH restart before the callback.
5. With the transport row enabled, remote workspaces and their sessions appear alongside local workspaces with virtual ids; search, pin, archive, rename, delete, reorder, and new session work on them. On the new-session page, the host selector next to the workspace control lists the local host and every registered remote host; choosing a host lists its workspaces, and a host without workspaces offers to initialize its default workspace. Choosing a workspace opens or reuses its blank session on the owning host and carries the current draft and attachments. Creating a remote workspace and adding or editing remote workspace folders through the directory picker are not supported. Remote session rows use the same running, unread, and failed status dots as local sessions.
6. Clicking a remote session opens it in the built-in conversation UI (Chat/Composer) as a virtual session; read state is handled by the built-in UI. Without the transport router, the fallback sidebar groups remote sessions by working directory, merges a group into a local workspace only when the path matches exactly, and shows unmatched groups as workspace rows without host names. In the fallback panel, only known append-origin surface events (`surfaceOp: 'append'`) are shown; replacement events such as compaction checkpoints and unknown events are ignored.

The Host `multiHostHub` service exposes `onSessionCompleted(listener)` for each completed remote turn observed by the hub's status monitor. A hub-side plugin can also open a remote `$events` stream through `remote(hostId).openEvents(connectionId)` to observe pending approval and question requests without answering them. The [PWA push plugin](../pwa-push/README.md) uses both hooks to deliver remote Session notifications from the hub while the browser app is closed.

The hub page refreshes its data every 15 seconds while visible and offers manual refresh actions. Remote unread and failed dots come from each remote host's notification stream; a host whose stream is unavailable still contributes its session list and reports the notification failure.

## DSH contract references

Wire types and protocol constants are referenced from the official DSH packages listed in the repository root `devDependencies`. The plugin package does not depend on them at runtime: type-only imports are erased, the transport script inlines the official constants at build time, and the unbundled Host outputs keep literal constants checked against the official literal types. After updating the root DSH `devDependencies`, run `bun run typecheck` to detect wire-contract drift; the transport script stays self-contained because DSH plugin practices forbid loading other Harness Client packages at runtime.

## Cloudflare Access setup

### With the cf CLI

Update the Access application's `oauth_configuration` manually so Managed OAuth is enabled and the hub callback URL `https://<hub-origin>/api/multi-host-hub/oauth/callback` is an allowed redirect URI.

The examples use the [`cf` CLI](https://github.com/cloudflare/cf) (Node.js 22.19.0 or later) and `jq`:

```sh
npm i -g cf
cf auth login                                # or set CLOUDFLARE_API_TOKEN with Access: Apps Write
export CLOUDFLARE_ACCOUNT_ID=<account-id>    # cf has no --account-id flag

cf zero-trust access applications list --name '<application name>' --exact | jq -r '.[0].id'
```

`update` replaces the whole application, so build the body from the application itself:

```sh
APP_ID=<application-id>
HUB_CALLBACK=https://dsh.example.com/api/multi-host-hub/oauth/callback

cf zero-trust access applications get "$APP_ID" \
  | jq --arg uri "$HUB_CALLBACK" '
      del(.id, .aud, .created_at, .updated_at)
      | .oauth_configuration = ((.oauth_configuration // {}) + {
          enabled: true,
          dynamic_client_registration: ((.oauth_configuration.dynamic_client_registration // {}) + {
            enabled: true,
            allowed_uris: (((.oauth_configuration.dynamic_client_registration.allowed_uris // []) + [$uri]) | unique)
          }),
          grant: ((.oauth_configuration.grant // {}) + { access_token_lifetime: "10m", session_duration: "336h" })
        })' > access-app.json

cf zero-trust access applications update "$APP_ID" --body:file access-app.json --dry-run
cf zero-trust access applications update "$APP_ID" --body:file access-app.json
```

`--dry-run` does not validate the body, so check that the printed body still carries `name`, `domain`, and `type`. After the update, `cf zero-trust access applications get "$APP_ID" | jq '{type, domain, policies, oauth_configuration}'` shows the saved application.

## Requirements and limitations

- Each remote host is read through its own DSH HTTP API, and the browser reaches remote hosts through the hub routes under `/api/multi-host-hub/transport/*`. The hub exchanges the host's root sign-in token (`GET <base>/?token=...`) for a persistent browser-session cookie and stores it in the host's credentials record (`payload.dshCookie`); the cookie is signed by the remote host's persisted browser-session key, so the connection survives a remote DSH restart even when the launch token changes. The launch token is needed again only when the cookie is missing, invalid, or expired. The cookie lifetime follows the remote host's `host-authentication-token` `cookieMaxAgeDays` setting (30 days by default), and the hub appears in the remote host's device list as a browser login. The root exchange is effective when the host's DSH answers at `/` (a path-prefixed base works when the proxy strips the prefix); if the root path does not return a cookie, the hub falls back to the `/connect` API cookie. Each re-exchange can add another browser login entry to the remote host's device list. The remote host must trust this host's `Host` authority (a hostname behind a tunnel needs its own `trustedHosts` entry, just as browser access does). Upload authentication retries an Access challenge with a forced Access refresh and retries a 401 after invalidating the stored browser-session cookie (up to three attempts), but because the upload body is streamed and never buffered these retries only apply to a bodyless request; a streaming upload returns the auth error on its first attempt.
- The hub accepts only registered hosts, an endpoint allowlist, and bounded request bodies; uplink item frames are limited to 256 KiB of UTF-8 bytes, upload bodies are streamed to the remote host without being buffered, and upload responses drop upstream `set-cookie`, `content-encoding`, `content-length`, and `transfer-encoding` headers.
- Cloudflare Access authentication uses Managed OAuth: the hub discovers the host's protected resource metadata (`/.well-known/cloudflare-access-protected-resource`), reads the team authorization server metadata (`/.well-known/oauth-authorization-server`), dynamically registers a public client for the callback URL, and runs the authorization code flow with PKCE. The hub server and the browser doing sign-in must be able to reach the host and Cloudflare's Access OAuth endpoints. Every Access application whose host is aggregated must allow the hub callback URL as a redirect URI; update its `oauth_configuration` manually with the cf CLI steps above.
- The remote API peer has owner authority on the remote host, so the local DSH owner can operate remote sessions and workspaces through the hub. The built-in conversation UI can open a remote session, send prompts or cancel turns, answer remote approval and user-question cards, use remote session search, office previews, terminals, subagents, jobs and tool results, session auto-resume, and file/image attachments. Remote workspace archive, pin, reorder, rename, and delete work. Creating a remote workspace and adding or editing remote workspace folders through the directory picker are not supported: `directoryPicker/*` is not routed and browses the local host, `workspace/create` without virtual ids stays local, and the folder-picking UI flow for environment editing targets the local host (direct `workspace/updateEnvironment` calls with a virtual `environmentId` still route). Terminal ids stay opaque and terminal calls route by their `agentId`/`sessionId`; user content containing an `mhh:` shape is neither rewritten nor used for host selection. When a workspace path collides between local and remote workspaces, the local workspace wins.
- The fallback `sidebar.workspaces` list replaces the built-in sidebar workspace list and does not offer the built-in list features such as search, pin, archive, rename, and reorder; use the built-in sidebar (transport router installed) for those. The fallback list also does not render other plugins' local-list slot extensions, such as `sidebar.workspaces.header.action` or `sidebar.session.row.*` entries.
- Remote session lists are snapshots from each host and include blank sessions, subagent children, and side conversations; the transport session list is capped per host at 10000 items by default (configurable with `transportSessionsMaxPerHost` in the transport row's Config). Each host's session list is bounded by a configurable transport-row timeout (default 2.5 seconds, set by `transportSessionsTimeoutMs`). Concurrent duplicate `$events` opens or non-`$events` stream opens for the same connection id supersede the older connection. Status records are held in memory by the remote host and reset when that host restarts. The transport router's host tracking, host-list refresh timeout, and reconnection are best-effort and depend on DSH internal contracts (`__DSH_TRANSPORT__`, `__DSH_FILE_UPLOAD__`, `webserver/index-inject`, the `$events` frame format, and the host-wide stream frame formats), so a DSH update may break them.
- The stored DSH tokens and OAuth refresh tokens remain in this host's credentials store if the plugin is later removed; remove the `multi-host-hub/host-*` records to delete them. A leftover `multi-host-hub/cloudflare` record from the removed GUI setup is ignored and can be deleted.
