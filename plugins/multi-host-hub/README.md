# Multi-host hub

Registers several DSH hosts in one place, lists their sessions grouped by project, and surfaces unread turn notifications from every host in a single page reached from the left sidebar as **Multi-host hub**.

## Install

Install from the [custom plugin index](https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json) or with **Plugins → Add plugin** using the absolute path to this directory. The Host half adds authenticated routes under `/api/multi-host-hub` and the Client half registers the sidebar entry and the `main` panel; removing the plugin removes both.

## Use

1. Open **Multi-host hub** in the left sidebar and switch to the **Hosts** tab.
2. For each host behind Cloudflare Access, configure its Access application as described in [Cloudflare Access setup](#cloudflare-access-setup).
3. Add a host with its display name, base URL, and the DSH launch token from the host's sign-in URL. Legacy records created with the older combined token field still load their DSH token; a stored Cloudflare Access service token pair is accepted and ignored.
4. For a host that reports Cloudflare Access sign-in is required, select **Sign in with Cloudflare Access** on the Hosts tab. The browser opens the Access sign-in page; after sign-in, the hub stores the OAuth tokens in this host's credentials store and refreshes the access token automatically. The DSH token and OAuth tokens never return to the browser.
5. On the **Sessions** tab, unread turn notifications from every host are listed first. Sessions are grouped by working directory; each project has a machine selector and an **Open** button that opens the latest session on the selected machine in a new browser tab. Session links use the target host's `#session=<id>` deep link, so the browser must be signed in to that host (DSH and Cloudflare Access, as configured there).

The page refreshes its aggregate every 15 seconds while visible and offers a manual **Refresh** action. Notifications come from each remote host's `sessionStatus/follow` stream; a host whose stream is unavailable still contributes its session list and reports the notification failure.

## Cloudflare Access setup

Each host behind Cloudflare Access needs its Access application enabled for Managed OAuth so the hub can sign in. The [`cf` CLI](https://github.com/cloudflare/cf) (Node.js 22.19.0 or later) changes these settings, and the examples below also use `jq`:

```sh
npm i -g cf
cf auth login                                # or set CLOUDFLARE_API_TOKEN with Access: Apps Write
export CLOUDFLARE_ACCOUNT_ID=<account-id>    # cf has no --account-id flag

cf zero-trust access applications list --name '<application name>' --exact | jq -r '.[0].id'
```

`update` replaces the whole application, so build the body from the application itself:

```sh
APP_ID=<application-id>
HUB_CALLBACK=https://dsh.example.com/api/multi-host-hub/oauth/callback   # <hub-origin>/api/multi-host-hub/oauth/callback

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

- `oauth_configuration.enabled` turns on Managed OAuth, `dynamic_client_registration.enabled` lets the hub register its own client, and `allowed_uris` must contain the hub callback URL.
- A short `access_token_lifetime` (5–15 minutes) with a long `session_duration` (for example `336h`) lets the hub refresh tokens silently.
- Do not pass `--zone`: these fields exist only on account-scoped applications.
- `--dry-run` does not validate the body, so check that the printed body still carries `name`, `domain`, and `type`. After the update, `cf zero-trust access applications get "$APP_ID" | jq '{type, domain, policies, oauth_configuration}'` shows the saved application.

## Requirements and limitations

- Each remote host is read through its own DSH HTTP API: `GET /connect?token=…&interactions=none`, `POST /api/session/list`, and the `sessionStatus/follow` Remote stream over `/api/remote.mux`. The remote host must return the API cookie and trust this host's `Host` authority (a hostname behind a tunnel needs its own `trustedHosts` entry, just as browser access does).
- Cloudflare Access authentication uses Managed OAuth: the hub discovers the host's protected resource metadata (`/.well-known/cloudflare-access-protected-resource`), reads the team authorization server metadata (`/.well-known/oauth-authorization-server`), dynamically registers a public client for the callback URL, and runs the authorization code flow with PKCE. The hub server and the browser doing sign-in must be able to reach the host and Cloudflare's Access OAuth endpoints. Every Access application whose host is aggregated must allow the hub callback URL as a redirect URI.
- Opening a session only opens the remote host in a new browser tab. This plugin never proxies conversation content or model requests, and it cannot mark remote notifications as read.
- Lists are read-only snapshots: blank sessions, subagent children, and side conversations are omitted from the session list, and at most 500 sessions per host are returned (newest first). Status records are held in memory by the remote host and reset when that host restarts.
- The stored DSH tokens and OAuth refresh tokens remain in this host's credentials store if the plugin is later removed; remove the `multi-host-hub/host-*` records to delete them.
