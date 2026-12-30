# Multi-host hub

Registers several DSH hosts in one place and integrates their remote workspaces and sessions into the left sidebar workspace list. Hosts are managed in the **Multi-host hub** page reached from the left sidebar.

## Install

Install from the [custom plugin index](https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json) or with **Plugins → Add plugin** using the absolute path to this directory. The Host half adds authenticated routes under `/api/multi-host-hub` and the Client half registers the sidebar entry, the `main` panels for the hub and remote sessions, and the combined workspace list in `sidebar.workspaces`; removing the plugin removes them and restores the built-in workspace list.

## Use

1. Open **Multi-host hub** in the left sidebar to manage hosts.
2. For each host behind Cloudflare Access, enable Managed OAuth on its Access application and allow the hub callback URL as a redirect URI as described in [Cloudflare Access setup](#cloudflare-access-setup).
3. Add a host with its display name, base URL, and either the DSH token or the host's sign-in URL. A sign-in URL must carry one `token` query parameter; when the URL field is empty, its base URL is filled in automatically, and when both are given they must match. Both the host root and its `/connect` endpoint are accepted; a trailing `/connect` path segment is removed to derive the base URL, so a host mounted at `/connect` itself is treated as the host root. Legacy records created with the older combined token field still load their DSH token, and legacy records whose DSH token field stores a sign-in URL load the bare token and its base URL; a stored Cloudflare Access service token pair is accepted and ignored.
4. For a host that reports Cloudflare Access sign-in is required, select **Sign in with Cloudflare Access** on the Hosts page. The browser opens the Access sign-in page; after sign-in, the hub stores the OAuth tokens in this host's credentials store and refreshes the access token automatically. The DSH token and OAuth tokens never return to the browser. A pending sign-in is stored with the host's credentials record, so it survives a plugin reload or DSH restart before the callback.
5. The left sidebar workspace list shows local workspaces and the remote workspaces of the registered hosts together, without a Remote divider or visible host names. Remote sessions are grouped by their working directory; sessions with the same directory share one group even across hosts, and sessions without a directory share the no-project group. A remote group is merged into a local workspace only when the workspace path matches the group's directory exactly; matching remote sessions are listed after the local sessions. Unmatched remote groups appear as workspace rows with the same look as local workspaces and no host name. Local workspaces expand to show their sessions; the workspace containing the current session, or an active remote session, starts expanded. Each local workspace row offers New session, Edit, and Delete actions subject to the current access permissions, and ungrouped local sessions appear under **Ungrouped**.
6. Remote session rows show the same running, unread, and failed status dots as local sessions. Clicking a remote session opens it in the same client's main panel instead of a new tab; the row tooltip carries the host name. The panel streams the remote session's conversation, sends prompts with Enter (Shift+Enter inserts a newline, and IME composition is respected), and stops a running turn. The transcript follows new output only while it is near the bottom, and reconnecting keeps the draft in the composer. Opening the session, focusing the panel while the page is visible, and finishing a turn mark it read on the remote host, so the remote unread dot clears. Approvals and questions still need the host's own UI, reachable from the panel's **Open on host** link, which opens the remote host session in a new tab. A host error or notification-stream warning is shown compactly above the workspace list, and when no hosts are registered and the local list is empty the sidebar links to the Multi-host hub Hosts page.

The sidebar header has **Add workspace** (when a directory picker is available) and **Refresh** buttons. The hub page and the sidebar refresh their data every 15 seconds while visible and offer manual refresh actions. Notifications come from each remote host's `sessionStatus/follow` stream and drive the remote unread and failed dots; a host whose stream is unavailable still contributes its session list and reports the notification failure.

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

- Each remote host is read through its own DSH HTTP API: `GET /connect?token=…&interactions=none`, `POST /api/session/list`, the `sessionStatus/follow` and `session/follow` Remote streams over `/api/remote.mux`, and the unary `session/prompt`, `session/cancel`, and `sessionStatus/mark` endpoints. Each `session/follow` opens a fresh API cookie because closing the stream socket invalidates it. The remote host must return the API cookie and trust this host's `Host` authority (a hostname behind a tunnel needs its own `trustedHosts` entry, just as browser access does).
- Cloudflare Access authentication uses Managed OAuth: the hub discovers the host's protected resource metadata (`/.well-known/cloudflare-access-protected-resource`), reads the team authorization server metadata (`/.well-known/oauth-authorization-server`), dynamically registers a public client for the callback URL, and runs the authorization code flow with PKCE. The hub server and the browser doing sign-in must be able to reach the host and Cloudflare's Access OAuth endpoints. Every Access application whose host is aggregated must allow the hub callback URL as a redirect URI; update its `oauth_configuration` manually with the cf CLI steps above.
- The remote API peer has owner authority on the remote host, so the local DSH owner can operate remote sessions (prompt, cancel, mark read) through the hub. The remote session panel displays the transcript and sends prompts, but approval and question cards are not rendered there; use **Open on host** to handle them on the remote host's own UI. Attachment (image/file) sending, queue operations, history paging older than the initial snapshot, and search are not supported. Only known append-origin surface events (`surfaceOp: 'append'`) are shown; replacement events such as compaction checkpoints and unknown events are ignored. Live assistant text is shown from text-delta frames and cleared when the durable assistant message arrives; live text already buffered in the initial snapshot is not reconstructed.
- While the plugin is loaded, its combined list replaces the built-in sidebar workspace list, so built-in list features such as search, pin, archive, rename, and reorder are not available. Local workspaces can still start a session, open the edit dialog, and be deleted from the combined list.
- The combined list does not render other plugins' local-list slot extensions, such as `sidebar.workspaces.header.action` or `sidebar.session.row.*` entries.
- Remote session lists are read-only snapshots: blank sessions, subagent children, and side conversations are omitted from the session list, and at most 500 sessions per host are returned (newest first). Status records are held in memory by the remote host and reset when that host restarts.
- The stored DSH tokens and OAuth refresh tokens remain in this host's credentials store if the plugin is later removed; remove the `multi-host-hub/host-*` records to delete them. A leftover `multi-host-hub/cloudflare` record from the removed GUI setup is ignored and can be deleted.
