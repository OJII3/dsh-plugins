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

export interface CloudflareConfig {
  clientId: string
  redirectUri: string
  authorizeUrl: string
  tokenUrl: string
  apiBase: string
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function envValue(env: Record<string, string | undefined>, name: string, fallback: string): string {
  const raw = isRecord(env) ? env[name] : undefined
  if (typeof raw !== 'string') return fallback
  const value = raw.trim()
  return value === '' ? fallback : value
}

export function resolveCloudflareConfig(env: Record<string, string | undefined> = {}): CloudflareConfig {
  return {
    clientId: envValue(env, 'MULTI_HOST_HUB_CF_CLIENT_ID', CLOUDFLARE_OAUTH_CLIENT_ID),
    redirectUri: envValue(env, 'MULTI_HOST_HUB_CF_REDIRECT_URI', CLOUDFLARE_OAUTH_REDIRECT_URI),
    authorizeUrl: envValue(env, 'MULTI_HOST_HUB_CF_AUTHORIZE_URL', CLOUDFLARE_OAUTH_AUTHORIZE_URL),
    tokenUrl: envValue(env, 'MULTI_HOST_HUB_CF_TOKEN_URL', CLOUDFLARE_OAUTH_TOKEN_URL),
    apiBase: envValue(env, 'MULTI_HOST_HUB_CF_API_BASE', CLOUDFLARE_API_BASE),
  }
}

export function isCloudflareAccountId(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value)
}

export function isCloudflareAppId(value: unknown): boolean {
  if (typeof value !== 'string') return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    || /^[0-9a-f]{32}$/i.test(value)
}

export function appDomainHostname(domain: unknown): string {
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

export function appDomainMatchesHost(domain: unknown, hostname: unknown): boolean {
  const pattern = appDomainHostname(domain)
  const target = typeof hostname === 'string' ? hostname.trim().toLowerCase() : ''
  if (pattern === '' || target === '') return false
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1)
    return target.endsWith(suffix) && target.length > suffix.length
  }
  return pattern === target
}

export function buildCloudflareAuthorizeUrl(
  config: Pick<CloudflareConfig, 'clientId' | 'redirectUri' | 'authorizeUrl'>,
  flow: { challenge: string; state: string },
): string {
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

export function cloudflareApiErrorDetail(payload: unknown, status: number): string {
  const parts: string[] = []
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

function readGrant(raw: unknown): Record<string, any> {
  const grant: Record<string, any> = isRecord(raw) ? { ...raw } : {}
  if (typeof grant.access_token_lifetime !== 'string' || grant.access_token_lifetime === '') {
    grant.access_token_lifetime = DEFAULT_ACCESS_TOKEN_LIFETIME
  }
  if (typeof grant.session_duration !== 'string' || grant.session_duration === '') {
    grant.session_duration = DEFAULT_SESSION_DURATION
  }
  return grant
}

export interface AccessOAuthPreview {
  enabledBefore: boolean
  enabledAfter: boolean
  dynamicRegistrationBefore: boolean
  dynamicRegistrationAfter: boolean
  allowedUrisBefore: string[]
  allowedUrisAfter: string[]
  addedUris: string[]
  grantBefore: Record<string, any>
  grantAfter: Record<string, any>
}

export function mergeAccessOAuthConfiguration(
  existing: unknown,
  callbackUri: string,
): { oauthConfiguration: Record<string, any>; preview: AccessOAuthPreview } {
  const current = isRecord(existing) ? existing : {}
  const registrationBefore = isRecord(current.dynamic_client_registration) ? current.dynamic_client_registration : {}
  const rawUris: unknown[] = Array.isArray(registrationBefore.allowed_uris) ? [...registrationBefore.allowed_uris] : []
  const allowedUrisBefore = rawUris.filter((uri): uri is string => typeof uri === 'string')
  const addedUris = allowedUrisBefore.includes(callbackUri) ? [] : [callbackUri]
  const allowedUrisAfter: unknown[] = [...rawUris, ...addedUris]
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

export function toAccessAppUpdateBody(app: Record<string, any>): Record<string, any> {
  const body: Record<string, any> = { ...app }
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
