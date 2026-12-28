/**
 * Remote DSH host client used by the multi-host hub. It speaks the host's own
 * HTTP API: token exchange through `/connect`, unary `/api` calls for Session
 * lists, and the `/api/remote.mux` WebSocket stream for reading records.
 */
import { randomUUID } from 'node:crypto'
import { openWebSocket } from './ws.js'

/** Failure carrying a stable code the Client localizes, plus technical detail. */
export class HostError extends Error {
  /**
   * @param {string} code - stable error code (`access-required`, `auth-failed`, `timeout`, `unreachable`, `forbidden`, `http`, `protocol`, `remote-error`).
   * @param {string} [detail] - technical detail shown beside the localized message.
   * @param {{refresh?: boolean, accessRefresh?: boolean}} [flags] - `refresh` marks a rejected DSH API credential that can be re-exchanged; `accessRefresh` marks a rejected Cloudflare Access token that can be refreshed.
   */
  constructor(code, detail = '', flags = {}) {
    super(detail === '' ? code : `${code}: ${detail}`)
    this.name = 'HostError'
    this.code = code
    this.detail = detail
    this.refresh = flags.refresh === true
    this.accessRefresh = flags.accessRefresh === true
  }
}

/**
 * Fold any thrown value into a HostError.
 * @param {unknown} error - failure to classify.
 * @returns {HostError} classified failure.
 */
export function toHostError(error) {
  if (error instanceof HostError) return error
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return new HostError('timeout', '')
  }
  if (error instanceof Error) return new HostError('unreachable', error.message)
  return new HostError('unreachable', String(error))
}

/**
 * Validate and normalize one host URL.
 * @param {unknown} raw - user-supplied base URL.
 * @returns {{value: string} | {error: 'url'}} normalized origin plus optional base path without a trailing slash.
 */
export function normalizeBaseUrl(raw) {
  if (typeof raw !== 'string') return { error: 'url' }
  const text = raw.trim()
  if (text === '' || text.length > 2048) return { error: 'url' }
  let url
  try {
    url = new URL(text)
  } catch {
    return { error: 'url' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'url' }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return { error: 'url' }
  const path = url.pathname.replace(/\/+$/, '')
  return { value: `${url.origin}${path}` }
}

/**
 * Validate and normalize one DSH launch token.
 * @param {unknown} raw - user-supplied DSH token.
 * @returns {{value: string} | {error: 'token'}} normalized token or failure.
 */
export function normalizeDshToken(raw) {
  if (typeof raw !== 'string') return { error: 'token' }
  const text = raw.trim()
  if (text === '' || text.length > 4096) return { error: 'token' }
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return { error: 'token' }
  return { value: text }
}

/**
 * Parse the legacy combined token field. Only the DSH launch token is used now;
 * an older stored Cloudflare Access service token pair is accepted and ignored.
 * Forms: `<dsh>`, `<id>:<secret> <dsh>`, or `<dsh> <id>:<secret>`.
 * @param {unknown} raw - stored legacy token field.
 * @returns {{dshToken: string, accessId: string, accessSecret: string} | {error: 'token'}} parsed legacy credentials.
 */
export function parseAuthToken(raw) {
  if (typeof raw !== 'string') return { error: 'token' }
  const text = raw.trim()
  if (text === '' || text.length > 4096) return { error: 'token' }
  if (/[\u0000-\u001f\u007f]/.test(text)) return { error: 'token' }
  let dshToken = ''
  let accessId = ''
  let accessSecret = ''
  for (const part of text.split(/\s+/)) {
    if (part.includes(':')) {
      const index = part.indexOf(':')
      const id = part.slice(0, index)
      const secret = part.slice(index + 1)
      if (id === '' || secret === '' || accessId !== '') return { error: 'token' }
      accessId = id
      accessSecret = secret
    } else if (dshToken === '') {
      dshToken = part
    } else {
      return { error: 'token' }
    }
  }
  if (dshToken === '') return { error: 'token' }
  return { dshToken, accessId, accessSecret }
}

/**
 * Headers carrying the current Cloudflare Access Managed OAuth token.
 * @param {{accessToken?: string}} auth - current request credentials.
 * @returns {Record<string, string>} request headers.
 */
export function authorizationHeaders(auth) {
  if (typeof auth.accessToken !== 'string' || auth.accessToken === '') return {}
  return { authorization: `Bearer ${auth.accessToken}` }
}

/**
 * Append a relative path to a normalized base URL.
 * @param {string} base - normalized base URL.
 * @param {string} path - relative path without a leading slash.
 * @returns {string} absolute URL.
 */
export function joinUrl(base, path) {
  return `${base}/${path}`
}

/**
 * Build the WebSocket URL for the remote stream mux.
 * @param {string} base - normalized base URL.
 * @returns {string} ws(s) URL.
 */
export function muxUrl(base) {
  const url = new URL(joinUrl(base, 'api/remote.mux'))
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

/**
 * Build the browser URL that opens one Session on a remote host.
 * @param {string} base - normalized base URL.
 * @param {string} sessionId - Session identity.
 * @returns {string} deep link consumed by the remote host's notification launcher.
 */
export function sessionDeepLink(base, sessionId) {
  return `${base}/#session=${encodeURIComponent(sessionId)}`
}

/**
 * Combine a parent signal with a per-operation deadline.
 * @param {AbortSignal|undefined} parent - monitor or plugin lifetime signal.
 * @param {number} ms - deadline in milliseconds.
 * @returns {AbortSignal} combined signal.
 */
function deadline(parent, ms) {
  const timeout = AbortSignal.timeout(ms)
  return parent === undefined ? timeout : AbortSignal.any([parent, timeout])
}

/**
 * Detect a Cloudflare Access challenge or login redirect from status and headers.
 * @param {number} status - HTTP status code.
 * @param {(name: string) => string | undefined} header - case-insensitive header reader.
 * @returns {boolean} whether Access refused the request.
 */
function isAccessChallengeParts(status, header) {
  if (status === 403 && header('cf-mitigated') === 'challenge') return true
  if (status >= 300 && status < 400) {
    const location = header('location') ?? ''
    if (/cloudflareaccess\.com/i.test(location)) return true
  }
  if (status === 401) {
    const challenge = header('www-authenticate') ?? ''
    if (/cloudflare-access|resource_metadata|Bearer\s+realm="OAuth"/i.test(challenge)) return true
  }
  return false
}

/**
 * Detect a Cloudflare Access challenge on a Fetch response.
 * @param {Response} response - response from the remote host.
 * @returns {boolean} whether Access refused the request.
 */
function isAccessChallenge(response) {
  return isAccessChallengeParts(response.status, name => response.headers.get(name) ?? undefined)
}

/**
 * Whether a rejected Access request carried a refreshable OAuth token.
 * @param {{accessToken?: string}} auth - credentials used for the request.
 * @returns {boolean} whether a token was present.
 */
function sentAccessToken(auth) {
  return typeof auth.accessToken === 'string' && auth.accessToken !== ''
}

/**
 * Collect cookie pairs and the latest expiry from Set-Cookie headers.
 * @param {Headers} headers - response headers.
 * @returns {{cookie: string, expiresAt: number}} cookie header value and absolute expiry.
 */
function readCookies(headers) {
  const entries = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  const pairs = []
  let expiresAt = 0
  for (const entry of entries) {
    const [pair, ...attributes] = entry.split(';')
    if (pair === undefined || !pair.includes('=')) continue
    pairs.push(pair.trim())
    for (const attribute of attributes) {
      const index = attribute.indexOf('=')
      if (index === -1) continue
      const name = attribute.slice(0, index).trim().toLowerCase()
      const value = attribute.slice(index + 1).trim()
      if (name === 'max-age') {
        const seconds = Number(value)
        if (Number.isFinite(seconds)) expiresAt = Math.max(expiresAt, Date.now() + seconds * 1000)
      } else if (name === 'expires') {
        const time = Date.parse(value)
        if (Number.isFinite(time)) expiresAt = Math.max(expiresAt, time)
      }
    }
  }
  if (expiresAt === 0) expiresAt = Date.now() + 3600_000
  return { cookie: pairs.join('; '), expiresAt }
}

/**
 * Exchange the DSH launch token for an API cookie through `/connect`.
 * @param {string} base - normalized remote host URL.
 * @param {{dshToken: string, accessToken?: string}} auth - current credentials.
 * @param {AbortSignal|undefined} signal - cancellation.
 * @param {typeof fetch} [fetchImpl] - fetch implementation for tests.
 * @returns {Promise<{cookie: string, expiresAt: number}>} API credentials.
 */
export async function connectApi(base, auth, signal, fetchImpl = fetch) {
  const url = new URL(joinUrl(base, 'connect'))
  url.searchParams.set('token', auth.dshToken)
  url.searchParams.set('interactions', 'none')
  let response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'text/plain, */*', ...authorizationHeaders(auth) },
      signal: deadline(signal, 10000),
    })
  } catch (error) {
    throw toHostError(error)
  }
  if (isAccessChallenge(response)) {
    try { await response.body?.cancel() } catch { /* nothing left to read */ }
    throw new HostError('access-required', `HTTP ${response.status}`, { accessRefresh: sentAccessToken(auth) })
  }
  const cookies = readCookies(response.headers)
  if ((response.status === 200 || response.status === 302 || response.status === 303) && cookies.cookie !== '') {
    try { await response.body?.cancel() } catch { /* nothing left to read */ }
    return cookies
  }
  let body = ''
  try { body = await response.text() } catch { /* diagnostics only */ }
  if (response.status === 400 || response.status === 401) {
    throw new HostError('auth-failed', `HTTP ${response.status}`)
  }
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location') ?? ''
    throw new HostError('auth-failed', `redirect to ${location || 'another page'}`)
  }
  throw new HostError(response.status === 403 ? 'forbidden' : 'http', `HTTP ${response.status}${body === '' ? '' : `: ${body.slice(0, 160).trim()}`}`)
}

/**
 * Invoke one unary Remote endpoint on a remote host.
 * @param {string} base - normalized remote host URL.
 * @param {{dshToken: string, accessToken?: string}} auth - current credentials.
 * @param {string} cookie - API cookie header value.
 * @param {string} endpoint - `<namespace>/<method>` endpoint.
 * @param {object} args - named argument object.
 * @param {AbortSignal|undefined} signal - cancellation.
 * @param {typeof fetch} [fetchImpl] - fetch implementation for tests.
 * @returns {Promise<unknown>} the endpoint's result value.
 */
export async function apiCall(base, auth, cookie, endpoint, args, signal, fetchImpl = fetch) {
  const rpcId = randomUUID()
  const body = JSON.stringify({
    type: 'client-request',
    rpcId,
    method: endpoint,
    payload: { args },
  })
  let response
  try {
    response = await fetchImpl(joinUrl(base, `api/${endpoint}`), {
      method: 'POST',
      redirect: 'manual',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        cookie,
        ...authorizationHeaders(auth),
      },
      body,
      signal: deadline(signal, 15000),
    })
  } catch (error) {
    throw toHostError(error)
  }
  if (isAccessChallenge(response)) {
    try { await response.body?.cancel() } catch { /* nothing left to read */ }
    throw new HostError('access-required', `HTTP ${response.status}`, { accessRefresh: sentAccessToken(auth) })
  }
  if (response.status === 401) {
    try { await response.body?.cancel() } catch { /* nothing left to read */ }
    throw new HostError('auth-failed', 'HTTP 401', { refresh: true })
  }
  if (!response.ok) {
    let text = ''
    try { text = await response.text() } catch { /* diagnostics only */ }
    throw new HostError(response.status === 403 ? 'forbidden' : 'http', `HTTP ${response.status}${text === '' ? '' : `: ${text.slice(0, 160).trim()}`}`)
  }
  let envelope
  try {
    envelope = await response.json()
  } catch (error) {
    throw new HostError('protocol', `response was not JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (envelope === null || typeof envelope !== 'object' || envelope.type !== 'server-response' || envelope.rpcId !== rpcId) {
    throw new HostError('protocol', 'unexpected response envelope')
  }
  const result = envelope.result
  if (result === null || typeof result !== 'object' || typeof result.ok !== 'boolean') {
    throw new HostError('protocol', 'missing result')
  }
  if (!result.ok) {
    const error = result.error ?? {}
    throw new HostError('remote-error', [error.code, error.message].filter(value => typeof value === 'string' && value !== '').join(': ') || 'remote call failed')
  }
  return result.value
}

/**
 * Read the Session list of a remote host.
 * @param {string} base - normalized remote host URL.
 * @param {{dshToken: string, accessToken?: string}} auth - current credentials.
 * @param {string} cookie - API cookie header value.
 * @param {AbortSignal|undefined} signal - cancellation.
 * @param {typeof fetch} [fetchImpl] - fetch implementation for tests.
 * @returns {Promise<unknown[]>} raw Session list rows.
 */
export async function listSessions(base, auth, cookie, signal, fetchImpl = fetch) {
  const value = await apiCall(base, auth, cookie, 'session/list', { _request: {} }, signal, fetchImpl)
  if (value === null || typeof value !== 'object' || !Array.isArray(value.items)) {
    throw new HostError('protocol', 'session/list returned no items')
  }
  return value.items
}

/**
 * Open the `sessionStatus/follow` stream on a remote host.
 * @param {string} base - normalized remote host URL.
 * @param {{dshToken: string, accessToken?: string}} auth - current credentials.
 * @param {string} cookie - API cookie header value for the stream's own API Peer.
 * @param {AbortSignal|undefined} signal - cancellation.
 * @returns {Promise<{on: (event: 'item'|'error'|'end'|'close', handler: (value?: unknown) => void) => void, cancel: () => void}>} stream handle.
 */
export async function followSessionStatus(base, auth, cookie, signal) {
  let socket
  try {
    socket = await openWebSocket(muxUrl(base), {
      headers: { ...authorizationHeaders(auth), cookie },
      timeoutMs: 10000,
      signal,
    })
  } catch (error) {
    if (error !== null && typeof error === 'object' && typeof error.statusCode === 'number' && error.responseHeaders !== null && typeof error.responseHeaders === 'object') {
      const headers = error.responseHeaders
      const readHeader = (name) => {
        const value = headers[name.toLowerCase()] ?? headers[name]
        if (Array.isArray(value)) return value.join(', ')
        return typeof value === 'string' ? value : undefined
      }
      if (isAccessChallengeParts(error.statusCode, readHeader)) {
        throw new HostError('access-required', `HTTP ${error.statusCode}`, { accessRefresh: sentAccessToken(auth) })
      }
    }
    throw toHostError(error)
  }
  const streamId = randomUUID()
  const listeners = new Map()
  const emit = (event, value) => {
    const set = listeners.get(event)
    if (set === undefined) return
    for (const handler of [...set]) {
      try { handler(value) } catch { /* subscriber failure stays with the subscriber */ }
    }
  }
  socket.on('close', () => emit('close'))
  socket.on('message', (text) => {
    if (typeof text !== 'string') return
    let frame
    try {
      frame = JSON.parse(text)
    } catch {
      return
    }
    if (frame === null || typeof frame !== 'object' || frame.streamId !== streamId) return
    if (frame.type === 'item') {
      emit('item', frame.value)
    } else if (frame.type === 'error') {
      const error = frame.error ?? {}
      const code = typeof error.code === 'string' ? error.code : 'remote-error'
      const message = typeof error.message === 'string' ? error.message : ''
      emit('error', new HostError('remote-error', message === '' ? code : `${code}: ${message}`))
    } else if (frame.type === 'end') {
      emit('end')
    }
  })
  const onAbort = () => {
    try { socket.close() } catch { /* already closed */ }
  }
  if (signal !== undefined) {
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    socket.sendText(JSON.stringify({
      type: 'open',
      streamId,
      endpoint: 'sessionStatus/follow',
      payload: { args: {} },
    }))
  } catch (error) {
    socket.close()
    throw toHostError(error)
  }
  return {
    on(event, handler) {
      let set = listeners.get(event)
      if (set === undefined) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(handler)
      // A close that happened before subscription still resolves the loop.
      if (event === 'close' && socket.closed) queueMicrotask(() => handler())
    },
    cancel() {
      try { socket.sendText(JSON.stringify({ type: 'cancel', streamId })) } catch { /* socket already closing */ }
      socket.close()
    },
  }
}
