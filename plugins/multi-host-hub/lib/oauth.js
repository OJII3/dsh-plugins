/**
 * Cloudflare Access Managed OAuth helpers for the multi-host hub. Implements
 * protected resource discovery (RFC 9728), authorization server metadata
 * (RFC 8414), dynamic client registration (RFC 7591), and the authorization
 * code flow with PKCE (RFC 7636).
 */
import { createHash, randomBytes } from 'node:crypto'

const REQUEST_TIMEOUT_MS = 15000
const PROBE_TIMEOUT_MS = 10000

/** Failure carrying a stable code the hub maps to a user-facing error. */
export class OAuthError extends Error {
  /**
   * @param {'oauth-unavailable'|'oauth-registration-failed'|'oauth-token-failed'|'oauth-expired'|'oauth-denied'} code - stable error code.
   * @param {string} [detail] - technical detail safe to show beside the localized message.
   * @param {string} [providerError] - OAuth error value returned by the authorization server, when present.
   * @param {boolean} [network] - whether the failure was a transport failure rather than an OAuth error response.
   */
  constructor(code, detail = '', providerError = '', network = false) {
    super(detail === '' ? code : `${code}: ${detail}`)
    this.name = 'OAuthError'
    this.code = code
    this.detail = detail
    this.providerError = providerError
    this.network = network
  }
}

/**
 * Combine a parent signal with a per-request deadline.
 * @param {AbortSignal|undefined} parent - operation signal.
 * @param {number} ms - deadline in milliseconds.
 * @returns {AbortSignal} combined signal.
 */
function deadline(parent, ms) {
  const timeout = AbortSignal.timeout(ms)
  return parent === undefined ? timeout : AbortSignal.any([parent, timeout])
}

/**
 * Present a transport failure as compact technical detail.
 * @param {unknown} error - thrown transport failure.
 * @returns {string} detail text.
 */
function networkDetail(error) {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'request timed out'
    return error.message
  }
  return String(error)
}

/**
 * Read a response body as JSON without throwing on non-JSON content.
 * @param {Response} response - HTTP response.
 * @returns {Promise<Record<string, any> | null>} parsed object, or null.
 */
async function readJson(response) {
  try {
    const value = await response.json()
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/**
 * Build readable detail from an OAuth error response.
 * @param {Record<string, any> | null} payload - parsed OAuth error body.
 * @param {number} status - HTTP status.
 * @returns {{detail: string, providerError: string}} stable detail and provider error value.
 */
function oauthFailure(payload, status) {
  if (payload !== null) {
    const providerError = typeof payload.error === 'string' ? payload.error : ''
    const description = typeof payload.error_description === 'string' ? payload.error_description : ''
    const parts = [providerError, description].filter(part => part !== '')
    if (parts.length > 0) return { detail: `HTTP ${status}: ${parts.join(': ')}`, providerError }
  }
  return { detail: `HTTP ${status}`, providerError: '' }
}

/**
 * Check that a value is an http(s) URL usable as an OAuth endpoint.
 * @param {unknown} value - candidate endpoint.
 * @returns {string | null} normalized URL or null when unusable.
 */
function endpointUrl(value) {
  if (typeof value !== 'string' || value === '') return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.toString()
  } catch {
    return null
  }
}

/**
 * Probe one host for Cloudflare Access Managed OAuth and resolve its
 * authorization server metadata.
 * @param {string} base - normalized remote host URL.
 * @param {typeof fetch} fetchImpl - fetch implementation for tests.
 * @param {AbortSignal|undefined} signal - cancellation.
 * @returns {Promise<object>} authorization server metadata plus the resource origin.
 */
export async function discoverOAuth(base, fetchImpl = fetch, signal) {
  const origin = new URL(base).origin
  let probe
  try {
    probe = await fetchImpl(`${origin}/`, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'application/json' },
      signal: deadline(signal, PROBE_TIMEOUT_MS),
    })
  } catch (error) {
    throw new OAuthError('oauth-unavailable', networkDetail(error), '', true)
  }
  let probeBody = ''
  try { probeBody = await probe.text() } catch { /* diagnostics only */ }
  if (probe.status >= 300 && probe.status < 400) {
    const location = probe.headers.get('location') ?? ''
    if (/cloudflareaccess\.com/i.test(location)) {
      throw new OAuthError('oauth-unavailable', 'Managed OAuth is not enabled for this host; enable it in the host Access application with the cf CLI and allow the hub callback URL as a redirect URI.')
    }
  }
  const challenge = probe.headers.get('www-authenticate') ?? ''
  const headerMatch = challenge.match(/resource_metadata="([^"]+)"/i)
  let resourceMetadataUrl = headerMatch === null ? null : headerMatch[1]
  if (resourceMetadataUrl === null && probe.status === 401) {
    try {
      const parsed = JSON.parse(probeBody)
      if (typeof parsed?.resource_metadata === 'string') resourceMetadataUrl = parsed.resource_metadata
    } catch { /* not a JSON challenge */ }
  }
  if (resourceMetadataUrl === null) {
    resourceMetadataUrl = `${origin}/.well-known/cloudflare-access-protected-resource`
  }
  let metadataLocation
  try {
    metadataLocation = new URL(resourceMetadataUrl)
  } catch {
    throw new OAuthError('oauth-unavailable', 'Cloudflare Access returned an invalid resource metadata URL.')
  }
  if (metadataLocation.protocol !== 'https:' && metadataLocation.protocol !== 'http:') {
    throw new OAuthError('oauth-unavailable', 'Cloudflare Access returned an unsupported resource metadata URL.')
  }
  if (metadataLocation.origin !== origin) {
    throw new OAuthError('oauth-unavailable', 'Cloudflare Access returned a resource metadata URL outside the host origin.')
  }
  let metadataResponse
  try {
    metadataResponse = await fetchImpl(metadataLocation, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: deadline(signal, PROBE_TIMEOUT_MS),
    })
  } catch (error) {
    throw new OAuthError('oauth-unavailable', networkDetail(error), '', true)
  }
  const resourceMetadata = await readJson(metadataResponse)
  if (!metadataResponse.ok || resourceMetadata === null) {
    throw new OAuthError('oauth-unavailable', `protected resource metadata returned HTTP ${metadataResponse.status}.`)
  }
  const servers = Array.isArray(resourceMetadata.authorization_servers)
    ? resourceMetadata.authorization_servers.filter(server => endpointUrl(server) !== null)
    : []
  let authorizationServer = servers[0]
  if (authorizationServer === undefined && typeof resourceMetadata.team_domain === 'string') {
    authorizationServer = endpointUrl(`https://${resourceMetadata.team_domain}`) ?? undefined
  }
  if (authorizationServer === undefined) {
    throw new OAuthError('oauth-unavailable', 'protected resource metadata names no authorization server.')
  }
  const metadataUrl = `${authorizationServer.replace(/\/+$/, '')}/.well-known/oauth-authorization-server`
  let serverResponse
  try {
    serverResponse = await fetchImpl(metadataUrl, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: deadline(signal, PROBE_TIMEOUT_MS),
    })
  } catch (error) {
    throw new OAuthError('oauth-unavailable', networkDetail(error), '', true)
  }
  const metadata = await readJson(serverResponse)
  if (!serverResponse.ok || metadata === null) {
    throw new OAuthError('oauth-unavailable', `authorization server metadata returned HTTP ${serverResponse.status}.`)
  }
  const authorizationEndpoint = endpointUrl(metadata.authorization_endpoint)
  const tokenEndpoint = endpointUrl(metadata.token_endpoint)
  const registrationEndpoint = endpointUrl(metadata.registration_endpoint)
  const grantTypes = Array.isArray(metadata.grant_types_supported) ? metadata.grant_types_supported : []
  const authMethods = Array.isArray(metadata.token_endpoint_auth_methods_supported) ? metadata.token_endpoint_auth_methods_supported : []
  const challengeMethods = Array.isArray(metadata.code_challenge_methods_supported) ? metadata.code_challenge_methods_supported : []
  if (authorizationEndpoint === null || tokenEndpoint === null || registrationEndpoint === null) {
    throw new OAuthError('oauth-unavailable', 'authorization server metadata is missing OAuth endpoints.')
  }
  if (!authMethods.includes('none') || !challengeMethods.includes('S256') || !grantTypes.includes('authorization_code')) {
    throw new OAuthError('oauth-unavailable', 'authorization server does not support public clients with PKCE.')
  }
  return {
    authorizationServer: authorizationServer.replace(/\/+$/, ''),
    resource: origin,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint,
  }
}

/**
 * Register a public OAuth client for one hub callback URL.
 * @param {{ registrationEndpoint: string, resource: string }} metadata - discovered authorization server metadata.
 * @param {{ redirectUri: string, fetchImpl?: typeof fetch, signal?: AbortSignal }} options - callback URL and request controls.
 * @returns {Promise<{clientId: string}>} registered public client identity.
 */
export async function registerOAuthClient(metadata, options) {
  const fetchImpl = options.fetchImpl ?? fetch
  let response
  try {
    response = await fetchImpl(metadata.registrationEndpoint, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: [options.redirectUri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code'],
        response_types: ['code'],
        resource: metadata.resource,
        client_name: 'DSH multi-host hub',
      }),
      signal: deadline(options.signal, REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new OAuthError('oauth-registration-failed', networkDetail(error), '', true)
  }
  const payload = await readJson(response)
  if (!response.ok || payload === null || typeof payload.client_id !== 'string' || payload.client_id === '') {
    const failure = oauthFailure(payload, response.status)
    throw new OAuthError('oauth-registration-failed', `${failure.detail} (redirect URI ${options.redirectUri})`, failure.providerError)
  }
  return { clientId: payload.client_id }
}

/**
 * Generate a PKCE verifier and S256 challenge. The challenge must begin with
 * an ASCII letter or digit so the authorization URL parameter parses cleanly.
 * @returns {{verifier: string, challenge: string}} PKCE pair.
 */
export function generatePkce() {
  for (;;) {
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    if (/^[A-Za-z0-9]/.test(challenge)) return { verifier, challenge }
  }
}

/**
 * Generate an OAuth state value that binds one callback to its pending flow.
 * @returns {string} random state.
 */
export function generateState() {
  return randomBytes(24).toString('base64url')
}

/**
 * Build the Cloudflare Access authorization URL for one PKCE flow.
 * @param {{ authorizationEndpoint: string, resource: string }} metadata - authorization server metadata.
 * @param {{ clientId: string, redirectUri: string, challenge: string, state: string }} flow - authorization parameters.
 * @returns {string} browser authorization URL.
 */
export function buildAuthorizeUrl(metadata, flow) {
  const url = new URL(metadata.authorizationEndpoint)
  url.searchParams.set('client_id', flow.clientId)
  url.searchParams.set('redirect_uri', flow.redirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('code_challenge', flow.challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('resource', metadata.resource)
  url.searchParams.set('state', flow.state)
  return url.toString()
}

/**
 * Exchange one authorization code for access and refresh tokens.
 * @param {string} tokenEndpoint - authorization server token endpoint.
 * @param {{ code: string, clientId: string, redirectUri: string, verifier: string }} params - authorization code grant parameters.
 * @param {typeof fetch} [fetchImpl] - fetch implementation for tests.
 * @param {AbortSignal|undefined} [signal] - cancellation.
 * @returns {Promise<{accessToken: string, refreshToken: string, expiresIn: number}>} token set.
 */
export async function exchangeOAuthCode(tokenEndpoint, params, fetchImpl = fetch, signal) {
  return tokenRequest(tokenEndpoint, new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    code_verifier: params.verifier,
  }), 'oauth-token-failed', fetchImpl, signal)
}

/**
 * Refresh an access token with a stored refresh token.
 * @param {string} tokenEndpoint - authorization server token endpoint.
 * @param {{ clientId: string, refreshToken: string }} params - refresh grant parameters.
 * @param {typeof fetch} [fetchImpl] - fetch implementation for tests.
 * @param {AbortSignal|undefined} [signal] - cancellation.
 * @returns {Promise<{accessToken: string, refreshToken: string, expiresIn: number}>} token set.
 */
export async function refreshOAuthToken(tokenEndpoint, params, fetchImpl = fetch, signal) {
  return tokenRequest(tokenEndpoint, new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: params.refreshToken,
    client_id: params.clientId,
  }), 'oauth-token-failed', fetchImpl, signal)
}

/**
 * Perform one token endpoint request and normalize the returned token set.
 * @param {string} tokenEndpoint - authorization server token endpoint.
 * @param {URLSearchParams} body - form-encoded grant parameters.
 * @param {string} errorCode - OAuthError code for failures.
 * @param {typeof fetch} fetchImpl - fetch implementation.
 * @param {AbortSignal|undefined} signal - cancellation.
 * @returns {Promise<{accessToken: string, refreshToken: string, expiresIn: number}>} token set.
 */
async function tokenRequest(tokenEndpoint, body, errorCode, fetchImpl, signal) {
  let response
  try {
    response = await fetchImpl(tokenEndpoint, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: deadline(signal, REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new OAuthError(errorCode, networkDetail(error), '', true)
  }
  const payload = await readJson(response)
  if (!response.ok || payload === null || typeof payload.access_token !== 'string' || payload.access_token === '') {
    const failure = oauthFailure(payload, response.status)
    throw new OAuthError(errorCode, failure.detail, failure.providerError)
  }
  const expiresIn = typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) && payload.expires_in > 0
    ? payload.expires_in
    : 900
  return {
    accessToken: payload.access_token,
    refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : '',
    expiresIn,
  }
}
