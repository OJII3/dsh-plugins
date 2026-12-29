/** Fake Cloudflare OAuth and dashboard API server for the hub setup tests. */
import http from 'node:http'
import { createHash, randomUUID } from 'node:crypto'

const READ_ONLY_APP_FIELDS = ['id', 'aud', 'created_at', 'updated_at']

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

function apiOk(response, result, resultInfo) {
  sendJson(response, 200, {
    success: true,
    errors: [],
    messages: [],
    result,
    ...(resultInfo === undefined ? {} : { result_info: resultInfo }),
  })
}

function apiError(response, status, errors) {
  sendJson(response, status, { success: false, errors, messages: [], result: null })
}

/**
 * Start a fake Cloudflare OAuth server and dashboard API.
 * @param {{clientId?: string, redirectUri?: string, scopes?: string, accounts?: {id: string, name: string}[], apps?: object[], expiresIn?: number, pageLimit?: number}} [options] - fake server settings. `pageLimit` caps the page size the API returns, so tests can force pagination.
 * @returns {Promise<object>} fake Cloudflare server handle.
 */
export async function startFakeCloudflare(options = {}) {
  const state = {
    clientId: options.clientId ?? 'cf-test-client',
    redirectUri: options.redirectUri ?? 'https://dsh-relay.ojii3.dev/',
    scopes: options.scopes ?? 'access-app.read access-app.write account.read',
    accounts: options.accounts ?? [],
    apps: new Map(),
    codes: new Map(),
    accessTokens: new Map(),
    refreshTokens: new Map(),
    authorizeRequests: [],
    tokenRequests: [],
    apiRequests: [],
    putRequests: [],
    apiFailure: null,
    tokenFailure: null,
    rejectAccessTokens: false,
    pageLimit: options.pageLimit ?? null,
    omitResultInfo: false,
    nextExpiresIn: options.expiresIn ?? 3600,
  }
  let baseUrl = ''

  const appKey = (accountId, appId) => `${accountId}/${appId}`

  const addApp = (accountId, app) => {
    state.apps.set(appKey(accountId, app.id), JSON.parse(JSON.stringify(app)))
    return app
  }
  for (const entry of options.apps ?? []) {
    if (typeof entry?.accountId !== 'string' || typeof entry?.id !== 'string') continue
    const { accountId, ...app } = entry
    addApp(accountId, app)
  }

  const pageOf = (items, url, fallbackPerPage) => {
    const requested = Number.parseInt(url.searchParams.get('per_page') ?? String(fallbackPerPage), 10)
    const wanted = Number.isFinite(requested) && requested > 0 ? requested : fallbackPerPage
    const limit = state.pageLimit !== null && state.pageLimit > 0 ? Math.min(wanted, state.pageLimit) : wanted
    const page = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1)
    const start = (page - 1) * limit
    const rows = items.slice(start, start + limit)
    return {
      rows,
      info: {
        page,
        per_page: limit,
        count: rows.length,
        total_count: items.length,
        total_pages: Math.max(1, Math.ceil(items.length / limit)),
      },
    }
  }

  const issueTokens = (response, clientId) => {
    const accessToken = `cf:access-${randomUUID()}`
    const refreshToken = `cf:refresh-${randomUUID()}`
    const expiresIn = state.nextExpiresIn
    state.accessTokens.set(accessToken, { clientId, expiresAt: Date.now() + expiresIn * 1000 })
    state.refreshTokens.set(refreshToken, { clientId })
    sendJson(response, 200, {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: expiresIn,
      scope: state.scopes,
      refresh_token: refreshToken,
    })
  }

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://fake-cloudflare')
    if (request.method === 'POST' && url.pathname === '/oauth2/token') {
      const form = new URLSearchParams(await readText(request))
      const grantType = form.get('grant_type') ?? ''
      state.tokenRequests.push(Object.fromEntries(form))
      const clientId = form.get('client_id') ?? ''
      if (grantType === 'authorization_code') {
        const codeValue = form.get('code') ?? ''
        const code = state.codes.get(codeValue)
        state.codes.delete(codeValue)
        const verifier = form.get('code_verifier') ?? ''
        const challenge = createHash('sha256').update(verifier).digest('base64url')
        if (
          code === undefined
          || code.clientId !== clientId
          || clientId !== state.clientId
          || code.redirectUri !== (form.get('redirect_uri') ?? '')
          || code.challenge !== challenge
        ) {
          sendJson(response, 400, { error: 'invalid_grant', error_description: 'authorization code or verifier mismatch' })
          return
        }
        issueTokens(response, clientId)
        return
      }
      if (grantType === 'refresh_token') {
        if (state.tokenFailure !== null) {
          const failure = state.tokenFailure
          sendJson(response, failure.status ?? 500, failure.error === undefined
            ? { error: 'server_error', error_description: failure.error_description ?? 'token endpoint failure' }
            : { error: failure.error, error_description: failure.error_description ?? '' })
          return
        }
        const refreshValue = form.get('refresh_token') ?? ''
        const record = state.refreshTokens.get(refreshValue)
        state.refreshTokens.delete(refreshValue)
        if (record === undefined || record.clientId !== clientId || clientId !== state.clientId) {
          sendJson(response, 400, { error: 'invalid_grant', error_description: 'refresh token is invalid' })
          return
        }
        issueTokens(response, clientId)
        return
      }
      sendJson(response, 400, { error: 'unsupported_grant_type', error_description: 'unsupported grant type' })
      return
    }
    if (url.pathname.startsWith('/client/v4/')) {
      state.apiRequests.push({
        method: request.method,
        path: url.pathname,
        query: url.search,
        authorization: request.headers.authorization ?? null,
      })
      if (state.apiFailure !== null) {
        apiError(response, state.apiFailure.status ?? 500, state.apiFailure.errors ?? [{ code: 10000, message: 'API failure' }])
        return
      }
      const header = request.headers.authorization ?? ''
      const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : ''
      const record = state.accessTokens.get(token)
      if (state.rejectAccessTokens || record === undefined || record.expiresAt <= Date.now()) {
        apiError(response, 401, [{ code: 10000, message: 'Authentication error' }])
        return
      }
      const parts = url.pathname.slice('/client/v4'.length).split('/').filter(Boolean)
      if (parts.length === 1 && parts[0] === 'accounts' && request.method === 'GET') {
        const { rows, info } = pageOf(state.accounts, url, 50)
        if (state.omitResultInfo) apiOk(response, rows)
        else apiOk(response, rows, info)
        return
      }
      if (parts.length === 4 && parts[0] === 'accounts' && parts[2] === 'access' && parts[3] === 'apps' && request.method === 'GET') {
        const accountId = parts[1]
        const apps = [...state.apps.entries()]
          .filter(([key]) => key.startsWith(`${accountId}/`))
          .map(([, app]) => app)
        const { rows, info } = pageOf(apps, url, 1000)
        if (state.omitResultInfo) apiOk(response, rows)
        else apiOk(response, rows, info)
        return
      }
      if (parts.length === 5 && parts[0] === 'accounts' && parts[2] === 'access' && parts[3] === 'apps') {
        const accountId = parts[1]
        const appId = parts[4]
        const key = appKey(accountId, appId)
        if (request.method === 'GET') {
          const app = state.apps.get(key)
          if (app === undefined) {
            apiError(response, 404, [{ code: 7003, message: 'Could not route to the Access application' }])
            return
          }
          apiOk(response, app)
          return
        }
        if (request.method === 'PUT') {
          const body = await readJson(request)
          if (body === null) {
            apiError(response, 400, [{ code: 1000, message: 'Invalid JSON body' }])
            return
          }
          const readOnly = READ_ONLY_APP_FIELDS.filter(field => field in body)
          if (Array.isArray(body.policies)) {
            body.policies.forEach((policy, index) => {
              if (policy === null || typeof policy !== 'object') return
              for (const field of ['created_at', 'updated_at']) {
                if (field in policy) readOnly.push(`policies[${index}].${field}`)
              }
            })
          }
          state.putRequests.push({ accountId, appId, body: JSON.parse(JSON.stringify(body)), readOnly })
          if (readOnly.length > 0) {
            apiError(response, 400, [{ code: 1000, message: `read-only fields are not allowed: ${readOnly.join(', ')}` }])
            return
          }
          state.apps.set(key, JSON.parse(JSON.stringify(body)))
          apiOk(response, body)
          return
        }
      }
      apiError(response, 404, [{ code: 7003, message: 'not found' }])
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
    /** Store one Access application under an account. */
    addApp(accountId, app) {
      return addApp(accountId, app)
    },
    /** Read a stored Access application, or undefined when absent. */
    getApp(accountId, appId) {
      const app = state.apps.get(appKey(accountId, appId))
      return app === undefined ? undefined : JSON.parse(JSON.stringify(app))
    },
    /** Approve one authorization URL and return the relay callback URL. */
    approve(authorizeUrl) {
      const url = new URL(authorizeUrl)
      const params = Object.fromEntries(url.searchParams)
      state.authorizeRequests.push({ url: authorizeUrl, params })
      if (params.response_type !== 'code') throw new Error('invalid authorization request')
      if (params.client_id !== state.clientId) throw new Error('unexpected client_id')
      if (params.redirect_uri !== state.redirectUri) throw new Error('unexpected redirect_uri')
      if (params.code_challenge_method !== 'S256' || typeof params.code_challenge !== 'string' || params.code_challenge === '') throw new Error('PKCE challenge missing')
      if (/^[A-Za-z0-9]$/.test(params.code_challenge[0] ?? '') === false) throw new Error('PKCE challenge must start with an alphanumeric character')
      const code = `cf-code-${randomUUID()}`
      state.codes.set(code, {
        clientId: params.client_id,
        redirectUri: params.redirect_uri,
        challenge: params.code_challenge,
      })
      const callback = new URL(params.redirect_uri)
      callback.searchParams.set('code', code)
      callback.searchParams.set('state', params.state ?? '')
      return callback.toString()
    },
    /** Deny one authorization URL and return the relay callback URL. */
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
    /** Whether the API currently accepts an access token. */
    isAccessTokenValid(token) {
      const record = state.accessTokens.get(token)
      return record !== undefined && record.expiresAt > Date.now()
    },
    /** Revoke all access tokens while leaving refresh tokens valid. */
    invalidateAccessTokens() {
      state.accessTokens.clear()
    },
    /** Revoke all refresh tokens so the next refresh requires a new login. */
    invalidateRefreshTokens() {
      state.refreshTokens.clear()
    },
    /** Expire every access token so the next API call receives 401. */
    expireAccessTokens() {
      for (const record of state.accessTokens.values()) record.expiresAt = 0
    },
    /** Stop the fake Cloudflare server. */
    async close() {
      const closed = new Promise((resolve) => server.close(resolve))
      server.closeAllConnections?.()
      await closed
    },
  }
}
