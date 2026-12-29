# Multi-host hub

Registers several DSH hosts in one place, lists their sessions grouped by project, and surfaces unread turn notifications from every host in a single page reached from the left sidebar as **Multi-host hub**.

## Install

Install from the [custom plugin index](https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json) or with **Plugins → Add plugin** using the absolute path to this directory. The Host half adds authenticated routes under `/api/multi-host-hub` and the Client half registers the sidebar entry and the `main` panel; removing the plugin removes both.

## Use

1. Open **Multi-host hub** in the left sidebar and switch to the **Hosts** tab.
2. For each host behind Cloudflare Access, select **Cloudflare Access setup** on its host row and follow the dialog as described in [Cloudflare Access setup](#cloudflare-access-setup).
3. Add a host with its display name, base URL, and either the DSH token or the host's sign-in URL. A sign-in URL must carry one `token` query parameter; when the URL field is empty, its base URL is filled in automatically, and when both are given they must match. Both the host root and its `/connect` endpoint are accepted; a trailing `/connect` path segment is removed to derive the base URL, so a host mounted at `/connect` itself is treated as the host root. Legacy records created with the older combined token field still load their DSH token; a stored Cloudflare Access service token pair is accepted and ignored.
4. For a host that reports Cloudflare Access sign-in is required, select **Sign in with Cloudflare Access** on the Hosts tab. The browser opens the Access sign-in page; after sign-in, the hub stores the OAuth tokens in this host's credentials store and refreshes the access token automatically. The DSH token and OAuth tokens never return to the browser.
5. On the **Sessions** tab, unread turn notifications from every host are listed first. Sessions are grouped by working directory; each project has a machine selector and an **Open** button that opens the latest session on the selected machine in a new browser tab. Session links use the target host's `#session=<id>` deep link, so the browser must be signed in to that host (DSH and Cloudflare Access, as configured there).

The page refreshes its aggregate every 15 seconds while visible and offers a manual **Refresh** action. Notifications come from each remote host's `sessionStatus/follow` stream; a host whose stream is unavailable still contributes its session list and reports the notification failure.

## Cloudflare Access setup

### From the GUI

1. On the **Hosts** tab, select **Cloudflare Access setup** on the host row.
2. Select **Log in with Cloudflare** and finish the login in the popup window.
3. Choose the Cloudflare account that owns the host's Access application.
4. Choose the Access application that protects the host. Applications whose domain hostname matches the host URL are listed first.
5. Review the changes and select **Apply**. The hub enables Managed OAuth on the application, allows the hub callback URL `https://<hub-origin>/api/multi-host-hub/oauth/callback` as a redirect URI, and keeps the existing grant values; a grant value that is absent is filled with `10m` for `access_token_lifetime` or `336h` for `session_duration`. The preview warns when the selected application's domain does not match the host.
6. Select **Sign in with Cloudflare Access** to sign in to the host.

Applying is idempotent: when Managed OAuth is already enabled, the callback URL is already allowed, and both grant values are set, the hub sends no update to Cloudflare and only checks that the host advertises Managed OAuth. The Cloudflare login is stored in the hub's credentials store as the `multi-host-hub/cloudflare` record; it is hub-wide, shared by every host this hub manages, and used only for Access application setup. The GUI setup needs outbound HTTPS from the hub to `dash.cloudflare.com` and `api.cloudflare.com`, and from the browser to `dash.cloudflare.com` and `https://dsh-relay.ojii3.dev/`. If the hub has no Cloudflare OAuth client configured, the dialog reports that setup is not configured.

### With the cf CLI (manual alternative)

If the hub's Cloudflare OAuth client is not configured, update the Access application manually.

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

### Maintainer setup

The GUI flow uses a public Cloudflare OAuth client registered for the relay page:

- Set the client id in `CLOUDFLARE_OAUTH_CLIENT_ID` in `src/cloudflare.ts`, or override it with `MULTI_HOST_HUB_CF_CLIENT_ID` at runtime.
- Register the exact redirect URI `https://dsh-relay.ojii3.dev/` for the client. The plugin requests the scopes `access-app.read access-app.write account-settings.read`; if the granted scopes change, sign in to Cloudflare again from the setup dialog so the new scopes are granted. The relay Worker serves the client URL `https://dsh-relay.ojii3.dev/` and its logo at `https://dsh-relay.ojii3.dev/logo.svg`.
- Serve `relay/index.html` at `https://dsh-relay.ojii3.dev/`. The page reads `code`, `state`, `error`, and `error_description` from the query string, posts `{type:'multi-host-hub:cf-oauth', code, state, error, error_description}` to the opener window, and closes itself. It is the registered redirect URI, so it must be served from exactly that URL. The `relay` directory is a Cloudflare Worker project (`wrangler.toml`, `_headers`, `worker.js`): deploy it with `wrangler deploy` from `plugins/multi-host-hub/relay`. Workers static assets serve the page with the `_headers` policy, the custom domain attaches `dsh-relay.ojii3.dev`, and `worker.js` answers other paths with 404.

The OAuth endpoints can be overridden for tests with `MULTI_HOST_HUB_CF_REDIRECT_URI`, `MULTI_HOST_HUB_CF_AUTHORIZE_URL`, `MULTI_HOST_HUB_CF_TOKEN_URL`, and `MULTI_HOST_HUB_CF_API_BASE`. The defaults are `https://dash.cloudflare.com/oauth2/auth`, `https://dash.cloudflare.com/oauth2/token`, and `https://api.cloudflare.com/client/v4`.

The Cloudflare OAuth tokens are stored in the hub credentials store under `multi-host-hub/cloudflare` as `{cloudflare: {accessToken, refreshToken, expiresAt}}`, shared by every host the hub manages, refreshed automatically, and never returned to the browser.

### Other hub domains

The bundled OAuth client and the shared relay at `https://dsh-relay.ojii3.dev/` work from any hub origin. The OAuth redirect always returns to the relay, which hands the authorization code to the hub page that opened the popup, so a hub's own domain never needs to be registered with the OAuth client. The hub's domain is used only for the Access application: the setup dialog allows `https://<hub-origin>/api/multi-host-hub/oauth/callback` on the selected application, and every hub keeps its own Cloudflare login in its own credentials store. To use a different relay or OAuth client, set `MULTI_HOST_HUB_CF_REDIRECT_URI` and `MULTI_HOST_HUB_CF_CLIENT_ID`, and register the same redirect URI on that client.

## Requirements and limitations

- Each remote host is read through its own DSH HTTP API: `GET /connect?token=…&interactions=none`, `POST /api/session/list`, and the `sessionStatus/follow` Remote stream over `/api/remote.mux`. The remote host must return the API cookie and trust this host's `Host` authority (a hostname behind a tunnel needs its own `trustedHosts` entry, just as browser access does).
- Cloudflare Access authentication uses Managed OAuth: the hub discovers the host's protected resource metadata (`/.well-known/cloudflare-access-protected-resource`), reads the team authorization server metadata (`/.well-known/oauth-authorization-server`), dynamically registers a public client for the callback URL, and runs the authorization code flow with PKCE. The hub server and the browser doing sign-in must be able to reach the host and Cloudflare's Access OAuth endpoints. Every Access application whose host is aggregated must allow the hub callback URL as a redirect URI; the Cloudflare Access setup dialog updates the application for you when the OAuth client is configured, otherwise use the cf CLI steps above.
- Opening a session only opens the remote host in a new browser tab. This plugin never proxies conversation content or model requests, and it cannot mark remote notifications as read.
- Lists are read-only snapshots: blank sessions, subagent children, and side conversations are omitted from the session list, and at most 500 sessions per host are returned (newest first). Status records are held in memory by the remote host and reset when that host restarts.
- The stored DSH tokens, OAuth refresh tokens, and the hub-wide Cloudflare login remain in this host's credentials store if the plugin is later removed; remove the `multi-host-hub/host-*` records and the `multi-host-hub/cloudflare` record to delete them.
