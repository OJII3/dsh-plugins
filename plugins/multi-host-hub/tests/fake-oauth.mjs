/** Fake Cloudflare Access Managed OAuth authorization server for the hub tests. */
import http from 'node:http'
import { createHash, randomUUID } from 'node:crypto'

async function readText(request) {
  let text = ''
  for await (const chunk of request) text += chunk
  return text
}

async function readJson(request) {
  try {
    return JSON.parse(await readText(request))
  } catch {
    return null
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

function tokenError(response, status, error, description) {
  sendJson(response, status, { error, error_description: description })
}

/**
 * Start a fake Cloudflare Access authorization server.
 * @param {{ allowedRedirectUris?: string[] | null, expiresIn?: number }} [options] - optional registration allowlist and token lifetime.
 * @returns {Promise<object>} fake OAuth server handle.
 */
export async function startFakeOAuth(options = {}) {
  const state = {
    clients: new Map(),
    codes: new Map(),
    accessTokens: new Map(),
    refreshTokens: new Map(),
    registrations: 0,
    authorizeRequests: [],
    tokenRequests: [],
    nextExpiresIn: options.expiresIn ?? 900,
    allowedRedirectUris: Array.isArray(options.allowedRedirectUris) ? options.allowedRedirectUris : null,
  }
  let baseUrl = ''

  const issueTokens = (response, clientId, resource) => {
    const accessToken = `oauth:access-${randomUUID()}`
    const refreshToken = `oauth:refresh-${randomUUID()}`
    const expiresIn = state.nextExpiresIn
    state.accessTokens.set(accessToken, { clientId, resource, expiresAt: Date.now() + expiresIn * 1000 })
    state.refreshTokens.set(refreshToken, { clientId, resource })
    sendJson(response, 200, {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: expiresIn,
      scope: '',
      resource: `${resource}/`,
      refresh_token: refreshToken,
    })
  }

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://fake-oauth')
    if (request.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
      sendJson(response, 200, {
        issuer: baseUrl,
        authorization_endpoint: `${baseUrl}/cdn-cgi/access/oauth/authorization`,
        token_endpoint: `${baseUrl}/cdn-cgi/access/oauth/token`,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:device_code'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
        revocation_endpoint: `${baseUrl}/cdn-cgi/access/oauth/revoke`,
        registration_endpoint: `${baseUrl}/cdn-cgi/access/oauth/registration`,
        code_challenge_methods_supported: ['S256'],
      })
      return
    }
    if (request.method === 'POST' && url.pathname === '/cdn-cgi/access/oauth/registration') {
      const body = await readJson(request)
      if (body === null || !Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0 || typeof body.resource !== 'string') {
        sendJson(response, 400, { error: 'invalid_client_metadata', error_description: 'redirect_uris and resource are required' })
        return
      }
      if (state.allowedRedirectUris !== null && !body.redirect_uris.every(uri => state.allowedRedirectUris.includes(uri))) {
        sendJson(response, 400, { error: 'invalid_redirect_uri', error_description: 'redirect_uri is not allowed for this application' })
        return
      }
      const clientId = `client-${randomUUID()}`
      state.clients.set(clientId, { ...body, client_id: clientId })
      state.registrations += 1
      sendJson(response, 201, {
        client_id: clientId,
        redirect_uris: body.redirect_uris,
        grant_types: body.grant_types,
        response_types: body.response_types,
        token_endpoint_auth_method: body.token_endpoint_auth_method ?? 'none',
        registration_client_uri: `${baseUrl}/cdn-cgi/access/oauth/registration/${clientId}`,
        client_id_issued_at: Math.floor(Date.now() / 1000),
      })
      return
    }
    if (request.method === 'POST' && url.pathname === '/cdn-cgi/access/oauth/token') {
      const form = new URLSearchParams(await readText(request))
      const grantType = form.get('grant_type') ?? ''
      state.tokenRequests.push(Object.fromEntries(form))
      if (grantType === 'authorization_code') {
        const codeValue = form.get('code') ?? ''
        const code = state.codes.get(codeValue)
        state.codes.delete(codeValue)
        const clientId = form.get('client_id') ?? ''
        const verifier = form.get('code_verifier') ?? ''
        const challenge = createHash('sha256').update(verifier).digest('base64url')
        if (code === undefined || code.clientId !== clientId || code.redirectUri !== (form.get('redirect_uri') ?? '') || code.challenge !== challenge) {
          tokenError(response, 400, 'invalid_grant', 'authorization code or verifier mismatch')
          return
        }
        issueTokens(response, clientId, code.resource)
        return
      }
      if (grantType === 'refresh_token') {
        const refreshValue = form.get('refresh_token') ?? ''
        const record = state.refreshTokens.get(refreshValue)
        const clientId = form.get('client_id') ?? ''
        state.refreshTokens.delete(refreshValue)
        if (record === undefined || record.clientId !== clientId) {
          tokenError(response, 400, 'invalid_grant', 'refresh token is invalid')
          return
        }
        issueTokens(response, clientId, record.resource)
        return
      }
      tokenError(response, 400, 'unsupported_grant_type', 'unsupported grant type')
      return
    }
    sendJson(response, 404, { error: 'not_found' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  baseUrl = `http://127.0.0.1:${address.port}`

  return {
    url: baseUrl,
    state,
    /** Approve one authorization URL and return the redirect callback URL. */
    approve(authorizeUrl) {
      const url = new URL(authorizeUrl)
      const params = Object.fromEntries(url.searchParams)
      state.authorizeRequests.push({ url: authorizeUrl, params })
      const client = state.clients.get(params.client_id ?? '')
      if (params.response_type !== 'code' || client === undefined) throw new Error('invalid authorization request')
      if (!client.redirect_uris.includes(params.redirect_uri)) throw new Error('redirect_uri was not registered')
      if (params.code_challenge_method !== 'S256' || typeof params.code_challenge !== 'string' || params.code_challenge === '') throw new Error('PKCE challenge missing')
      if ((params.code_challenge[0] ?? '').match(/^[A-Za-z0-9]$/) === null) throw new Error('PKCE challenge must start with an alphanumeric character')
      const code = `code-${randomUUID()}`
      state.codes.set(code, {
        clientId: params.client_id,
        redirectUri: params.redirect_uri,
        challenge: params.code_challenge,
        resource: params.resource ?? '',
      })
      const callback = new URL(params.redirect_uri)
      callback.searchParams.set('code', code)
      callback.searchParams.set('state', params.state ?? '')
      return callback.toString()
    },
    /** Deny one authorization URL and return the redirect callback URL. */
    deny(authorizeUrl) {
      const url = new URL(authorizeUrl)
      const params = Object.fromEntries(url.searchParams)
      state.authorizeRequests.push({ url: authorizeUrl, params })
      const callback = new URL(params.redirect_uri)
      callback.searchParams.set('error', 'access_denied')
      callback.searchParams.set('error_description', 'denied in test')
      callback.searchParams.set('state', params.state ?? '')
      return callback.toString()
    },
    /** Whether the OAuth server currently accepts an access token. */
    isAccessTokenValid(token) {
      const record = state.accessTokens.get(token)
      return record !== undefined && record.expiresAt > Date.now()
    },
    /** Revoke all access tokens while leaving refresh tokens valid. */
    invalidateAccessTokens() {
      state.accessTokens.clear()
    },
    /** Revoke all refresh tokens so the next refresh requires interactive sign-in. */
    invalidateRefreshTokens() {
      state.refreshTokens.clear()
    },
    /** Stop the fake OAuth server. */
    async close() {
      const closed = new Promise((resolve) => server.close(resolve))
      server.closeAllConnections?.()
      await closed
    },
  }
}
