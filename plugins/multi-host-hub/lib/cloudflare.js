/**
 * Cloudflare OAuth client and Access application setup helpers for the
 * multi-host hub. A public OAuth client registered for the relay page lets the
 * hub read Cloudflare accounts and Access applications and enable Managed
 * OAuth on a host's Access application without the cf CLI.
 */

/**
 * OAuth client id of the public Cloudflare OAuth client registered for the
 * relay page. Override with `MULTI_HOST_HUB_CF_CLIENT_ID`; an empty client id
 * makes the setup actions report `cf-not-configured`.
 */
export const CLOUDFLARE_OAUTH_CLIENT_ID = 'cf82997eb1f93a1641fa2c6e81fbb031'

/** Relay page that receives the Cloudflare OAuth redirect (exact registered redirect URI). */
export const CLOUDFLARE_OAUTH_REDIRECT_URI = 'https://dsh-relay.ojii3.dev/'

/** Cloudflare OAuth 2.0 authorization endpoint. */
export const CLOUDFLARE_OAUTH_AUTHORIZE_URL = 'https://dash.cloudflare.com/oauth2/auth'

/** Cloudflare OAuth 2.0 token endpoint. */
export const CLOUDFLARE_OAUTH_TOKEN_URL = 'https://dash.cloudflare.com/oauth2/token'

/** Cloudflare API base URL. */
export const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4'

/** OAuth scopes requested for Access application setup. */
export const CLOUDFLARE_OAUTH_SCOPES = 'access-app.read access-app.write account-settings.read'

/** Reserved credential record id for the hub-wide Cloudflare OAuth tokens. */
export const CLOUDFLARE_RECORD_ID = 'cloudflare'

/** Access token lifetime used when the application has no grant value yet. */
export const DEFAULT_ACCESS_TOKEN_LIFETIME = '10m'

/** Session duration used when the application has no grant value yet. */
export const DEFAULT_SESSION_DURATION = '336h'

/**
 * Test whether a wire value is a plain object.
 * @param {unknown} value - value to inspect.
 * @returns {value is Record<string, any>} whether it is a non-array object.
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read an environment override, falling back when it is absent or empty.
 * @param {Record<string, string | undefined>} env - environment variables.
 * @param {string} name - variable name.
 * @param {string} fallback - value used when the variable is unset.
 * @returns {string} configured value.
 */
function envValue(env, name, fallback) {
  const raw = isRecord(env) ? env[name] : undefined
  if (typeof raw !== 'string') return fallback
  const value = raw.trim()
  return value === '' ? fallback : value
}

/**
 * Build the Cloudflare OAuth client configuration from environment overrides.
 * @param {Record<string, string | undefined>} [env] - environment variables.
 * @returns {{clientId: string, redirectUri: string, authorizeUrl: string, tokenUrl: string, apiBase: string}} client configuration.
 */
export function resolveCloudflareConfig(env = {}) {
  return {
    clientId: envValue(env, 'MULTI_HOST_HUB_CF_CLIENT_ID', CLOUDFLARE_OAUTH_CLIENT_ID),
    redirectUri: envValue(env, 'MULTI_HOST_HUB_CF_REDIRECT_URI', CLOUDFLARE_OAUTH_REDIRECT_URI),
    authorizeUrl: envValue(env, 'MULTI_HOST_HUB_CF_AUTHORIZE_URL', CLOUDFLARE_OAUTH_AUTHORIZE_URL),
    tokenUrl: envValue(env, 'MULTI_HOST_HUB_CF_TOKEN_URL', CLOUDFLARE_OAUTH_TOKEN_URL),
    apiBase: envValue(env, 'MULTI_HOST_HUB_CF_API_BASE', CLOUDFLARE_API_BASE),
  }
}

/**
 * Test whether a value is a Cloudflare account id (32 hex chars).
 * @param {unknown} value - candidate id.
 * @returns {boolean} whether the id is safe to place in an API path.
 */
export function isCloudflareAccountId(value) {
  return typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value)
}

/**
 * Test whether a value is a Cloudflare Access application id: a UUID, or the
 * legacy 32-hex access identifier the API still accepts.
 * @param {unknown} value - candidate id.
 * @returns {boolean} whether the id is safe to place in an API path.
 */
export function isCloudflareAppId(value) {
  if (typeof value !== 'string') return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    || /^[0-9a-f]{32}$/i.test(value)
}

/**
 * Read the hostname of one Access application domain.
 * @param {unknown} domain - application domain, with or without a scheme.
 * @returns {string} lowercase hostname, or an empty string when unusable.
 */
export function appDomainHostname(domain) {
  if (typeof domain !== 'string') return ''
  const text = domain.trim()
  if (text === '') return ''
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)
    return url.hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * Test whether an Access application domain covers one host hostname. A
 * wildcard domain (`*.example.com`) matches its subdomains but not the bare
 * domain.
 * @param {unknown} domain - application domain, with or without a scheme.
 * @param {unknown} hostname - host hostname to compare.
 * @returns {boolean} whether the application protects the host.
 */
export function appDomainMatchesHost(domain, hostname) {
  const pattern = appDomainHostname(domain)
  const target = typeof hostname === 'string' ? hostname.trim().toLowerCase() : ''
  if (pattern === '' || target === '') return false
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1)
    return target.endsWith(suffix) && target.length > suffix.length
  }
  return pattern === target
}

/**
 * Build the Cloudflare authorization URL for one PKCE flow.
 * @param {{clientId: string, redirectUri: string, authorizeUrl: string}} config - OAuth client configuration.
 * @param {{challenge: string, state: string}} flow - PKCE challenge and state.
 * @returns {string} browser authorization URL.
 */
export function buildCloudflareAuthorizeUrl(config, flow) {
  const url = new URL(config.authorizeUrl)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', config.clientId)
  url.searchParams.set('redirect_uri', config.redirectUri)
  url.searchParams.set('scope', CLOUDFLARE_OAUTH_SCOPES)
  url.searchParams.set('state', flow.state)
  url.searchParams.set('code_challenge', flow.challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return url.toString()
}

/**
 * Build readable detail from a Cloudflare API error envelope.
 * @param {Record<string, any> | null} payload - parsed API response body.
 * @param {number} status - HTTP status.
 * @returns {string} stable technical detail.
 */
export function cloudflareApiErrorDetail(payload, status) {
  const parts = []
  if (isRecord(payload) && Array.isArray(payload.errors)) {
    for (const item of payload.errors) {
      if (!isRecord(item)) continue
      const code = typeof item.code === 'number' || typeof item.code === 'string' ? String(item.code) : ''
      const message = typeof item.message === 'string' ? item.message : ''
      const text = [code, message].filter(part => part !== '').join(' ')
      if (text !== '') parts.push(text)
    }
  }
  const base = `HTTP ${status}`
  return parts.length === 0 ? base : `${base}: ${parts.join('; ')}`
}

/**
 * Read the effective Access grant values, filling absent fields with defaults.
 * @param {unknown} raw - stored `oauth_configuration.grant` value.
 * @returns {Record<string, any>} grant values that preserve extra fields.
 */
function readGrant(raw) {
  const grant = isRecord(raw) ? { ...raw } : {}
  if (typeof grant.access_token_lifetime !== 'string' || grant.access_token_lifetime === '') {
    grant.access_token_lifetime = DEFAULT_ACCESS_TOKEN_LIFETIME
  }
  if (typeof grant.session_duration !== 'string' || grant.session_duration === '') {
    grant.session_duration = DEFAULT_SESSION_DURATION
  }
  return grant
}

/**
 * Merge Managed OAuth settings for one hub callback URL into an Access
 * application's `oauth_configuration`, preserving every other field.
 * @param {unknown} existing - current `oauth_configuration` value.
 * @param {string} callbackUri - hub OAuth callback URL to allow.
 * @returns {{oauthConfiguration: Record<string, any>, preview: object}} merged configuration and its preview.
 */
export function mergeAccessOAuthConfiguration(existing, callbackUri) {
  const current = isRecord(existing) ? existing : {}
  const registrationBefore = isRecord(current.dynamic_client_registration) ? current.dynamic_client_registration : {}
  const rawUris = Array.isArray(registrationBefore.allowed_uris) ? [...registrationBefore.allowed_uris] : []
  const allowedUrisBefore = rawUris.filter(uri => typeof uri === 'string')
  const addedUris = allowedUrisBefore.includes(callbackUri) ? [] : [callbackUri]
  const allowedUrisAfter = [...rawUris, ...addedUris]
  const grantBefore = readGrant(current.grant)
  const grantAfter = { ...grantBefore }
  const oauthConfiguration = {
    ...current,
    enabled: true,
    dynamic_client_registration: {
      ...registrationBefore,
      enabled: true,
      allowed_uris: allowedUrisAfter,
    },
    grant: grantAfter,
  }
  return {
    oauthConfiguration,
    preview: {
      enabledBefore: current.enabled === true,
      enabledAfter: true,
      dynamicRegistrationBefore: registrationBefore.enabled === true,
      dynamicRegistrationAfter: true,
      allowedUrisBefore,
      allowedUrisAfter: [...allowedUrisBefore, ...addedUris],
      addedUris,
      grantBefore,
      grantAfter,
    },
  }
}

/**
 * Build the PUT body for one Access application. Cloudflare replaces the whole
 * application and rejects read-only fields, so copy the application and remove
 * them from the application and from each nested policy.
 * @param {Record<string, any>} app - current Access application.
 * @returns {Record<string, any>} update body.
 */
export function toAccessAppUpdateBody(app) {
  const body = { ...app }
  delete body.id
  delete body.aud
  delete body.created_at
  delete body.updated_at
  if (Array.isArray(body.policies)) {
    body.policies = body.policies.map((policy) => {
      if (!isRecord(policy)) return policy
      const copy = { ...policy }
      delete copy.created_at
      delete copy.updated_at
      return copy
    })
  }
  return body
}
