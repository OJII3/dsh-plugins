/**
 * Remote DSH host client used by the multi-host hub. It speaks the host's own
 * HTTP API: token exchange through `/connect`, unary `/api` calls for Session
 * lists, and the `/api/remote.mux` WebSocket stream for reading records.
 */
import { randomUUID } from 'node:crypto'
import { openWebSocket } from './ws.js'
import type {
  RemoteStreamClientMessage,
  RemoteStreamServerMessage,
} from '@deepseek-ai/dsh-api-gateway/stream-protocol'
import type {
  ClientRequest,
  ConnectionRpcFailure,
  ConnectionRpcResult,
  RpcId,
  ServerResponse,
} from '@deepseek-ai/dsh-client-connection'
import type { SessionFollowRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

// The Host build is unbundled, so this wire constant stays literal here; its
// official literal type still catches a DSH value change at type-check time.
type GatewayStreamProtocol = typeof import('@deepseek-ai/dsh-api-gateway/stream-protocol')
const REMOTE_STREAM_MUX_PATH: GatewayStreamProtocol['REMOTE_STREAM_MUX_PATH'] = '/api/remote.mux'

export interface RemoteAuth {
  dshToken: string
  accessToken?: string
}

export interface ApiCookie {
  cookie: string
  expiresAt: number
}

export interface StatusStream {
  on(event: 'item' | 'error' | 'end' | 'close', handler: (value?: unknown) => void): void
  cancel(): void
  sendItem?(value: unknown): void
  sendEnd?(): void
}

/** Structured failure returned by a remote unary RPC result. */
export type RemoteRpcError = ConnectionRpcFailure

export type RemoteRpcResult = ConnectionRpcResult<unknown>

/** Failure carrying a stable code the Client localizes, plus technical detail. */
export class HostError extends Error {
  code: string
  detail: string
  refresh: boolean
  accessRefresh: boolean
  remote?: RemoteRpcError

  constructor(code: string, detail = '', flags: { refresh?: boolean; accessRefresh?: boolean; remote?: RemoteRpcError } = {}) {
    super(detail === '' ? code : `${code}: ${detail}`)
    this.name = 'HostError'
    this.code = code
    this.detail = detail
    this.refresh = flags.refresh === true
    this.accessRefresh = flags.accessRefresh === true
    if (flags.remote !== undefined) this.remote = flags.remote
  }
}

export function toHostError(error: unknown): HostError {
  if (error instanceof HostError) return error
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return new HostError('timeout', '')
  }
  if (error instanceof Error) return new HostError('unreachable', error.message)
  return new HostError('unreachable', String(error))
}

export function normalizeBaseUrl(raw: unknown): { value: string } | { error: 'url' } {
  if (typeof raw !== 'string') return { error: 'url' }
  const text = raw.trim()
  if (text === '' || text.length > 2048) return { error: 'url' }
  let url: URL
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

export function normalizeDshToken(raw: unknown): { value: string } | { error: 'token' } {
  if (typeof raw !== 'string') return { error: 'token' }
  const text = raw.trim()
  if (text === '' || text.length > 4096) return { error: 'token' }
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return { error: 'token' }
  return { value: text }
}

export interface DshAuthInput {
  dshToken: string
  url?: string
}

/**
 * Accepts either a bare DSH token or a DSH sign-in URL carrying a single
 * `token` query parameter. A sign-in URL also yields its base URL.
 */
export function parseDshAuthInput(raw: unknown): DshAuthInput | { error: 'token' | 'url' } {
  if (typeof raw !== 'string') return { error: 'token' }
  const text = raw.trim()
  if (text === '' || text.length > 4096) return { error: 'token' }
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return { error: 'token' }
  if (/^https?:\/\//i.test(text)) {
    let url: URL
    try {
      url = new URL(text)
    } catch {
      return { error: 'url' }
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'url' }
    if (url.username !== '' || url.password !== '' || url.hash !== '') return { error: 'url' }
    const tokens = url.searchParams.getAll('token')
    if (tokens.length !== 1) return { error: 'url' }
    const normalized = normalizeDshToken(tokens[0])
    if ('error' in normalized) return { error: 'url' }
    let path = url.pathname.replace(/\/+$/, '')
    if (path === '/connect') path = ''
    else if (path.endsWith('/connect')) path = path.slice(0, -'/connect'.length)
    const base = normalizeBaseUrl(`${url.origin}${path}`)
    if ('error' in base) return { error: 'url' }
    return { dshToken: normalized.value, url: base.value }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return { error: 'url' }
  const normalized = normalizeDshToken(text)
  if ('error' in normalized) return { error: 'token' }
  return { dshToken: normalized.value }
}

export function parseAuthToken(raw: unknown): { dshToken: string; accessId: string; accessSecret: string } | { error: 'token' } {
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

export function authorizationHeaders(auth: { accessToken?: string }): Record<string, string> {
  if (typeof auth.accessToken !== 'string' || auth.accessToken === '') return {}
  return { authorization: `Bearer ${auth.accessToken}` }
}

export function joinUrl(base: string, path: string): string {
  return `${base}/${path}`
}

export function muxUrl(base: string): string {
  const url = new URL(joinUrl(base, REMOTE_STREAM_MUX_PATH.replace(/^\/+/, '')))
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

export function sessionDeepLink(base: string, sessionId: string): string {
  return `${base}/#session=${encodeURIComponent(sessionId)}`
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deadline(parent: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms)
  return parent === undefined ? timeout : AbortSignal.any([parent, timeout])
}

export function isAccessChallengeParts(status: number, header: (name: string) => string | undefined): boolean {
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

function isAccessChallenge(response: Response): boolean {
  return isAccessChallengeParts(response.status, name => response.headers.get(name) ?? undefined)
}

function sentAccessToken(auth: { accessToken?: string }): boolean {
  return typeof auth.accessToken === 'string' && auth.accessToken !== ''
}

function readCookies(headers: Headers): ApiCookie {
  const entries = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  const pairs: string[] = []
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

export async function connectApi(
  base: string,
  auth: RemoteAuth,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch = fetch,
  interactions: 'none' | 'answer' = 'none',
): Promise<ApiCookie> {
  const url = new URL(joinUrl(base, 'connect'))
  url.searchParams.set('token', auth.dshToken)
  url.searchParams.set('interactions', interactions)
  let response: Response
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

export async function rpcCall(
  base: string,
  auth: RemoteAuth,
  cookie: string,
  endpoint: string,
  args: object,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<RemoteRpcResult> {
  const rpcId = randomUUID() as RpcId
  const request: ClientRequest = {
    type: 'client-request',
    rpcId,
    method: endpoint,
    payload: { args },
  }
  const body = JSON.stringify(request)
  let response: Response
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
  let envelope: unknown
  try {
    envelope = await response.json()
  } catch (error) {
    throw new HostError('protocol', `response was not JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (envelope === null || typeof envelope !== 'object'
    || !('type' in envelope) || envelope.type !== 'server-response'
    || !('rpcId' in envelope) || envelope.rpcId !== rpcId) {
    throw new HostError('protocol', 'unexpected response envelope')
  }
  const responseEnvelope = envelope as ServerResponse
  const result: unknown = responseEnvelope.result
  if (result === null || typeof result !== 'object' || !('ok' in result) || typeof result.ok !== 'boolean') {
    throw new HostError('protocol', 'missing result')
  }
  const rpcResult = result as ConnectionRpcResult<unknown>
  if (!rpcResult.ok) {
    const error = 'error' in result && isRecord(result.error) ? result.error : {}
    const failure: ConnectionRpcFailure = {
      code: typeof error.code === 'string' ? error.code : '',
      message: typeof error.message === 'string' ? error.message : '',
      details: ('details' in error ? error.details : {}) as object,
    }
    return {
      ok: false,
      error: failure,
    }
  }
  return { ok: true, value: 'value' in result ? result.value : undefined }
}

export async function apiCall(
  base: string,
  auth: RemoteAuth,
  cookie: string,
  endpoint: string,
  args: object,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const result = await rpcCall(base, auth, cookie, endpoint, args, signal, fetchImpl)
  if (!result.ok) {
    throw new HostError('remote-error', [result.error.code, result.error.message].filter(value => value !== '').join(': ') || 'remote call failed')
  }
  return result.value
}

export async function listSessions(
  base: string,
  auth: RemoteAuth,
  cookie: string,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown[]> {
  const value = await apiCall(base, auth, cookie, 'session/list', { _request: {} }, signal, fetchImpl)
  if (value === null || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)) {
    throw new HostError('protocol', 'session/list returned no items')
  }
  return value.items
}

export async function followStream(
  base: string,
  auth: RemoteAuth,
  cookie: string,
  endpoint: string,
  args: object,
  signal: AbortSignal | undefined,
): Promise<StatusStream> {
  let socket: Awaited<ReturnType<typeof openWebSocket>>
  try {
    socket = await openWebSocket(muxUrl(base), {
      headers: { ...authorizationHeaders(auth), cookie },
      timeoutMs: 10000,
      signal,
    })
  } catch (error) {
    const record = error !== null && typeof error === 'object' ? error as Record<string, any> : null
    const rawStatus = record !== null && typeof record.statusCode === 'number' ? record.statusCode : undefined
    const message = error instanceof Error ? error.message : String(error)
    const messageStatus = /HTTP\s+(\d{3})/i.exec(message)
    const statusCode = rawStatus ?? (messageStatus !== null ? Number(messageStatus[1]) : undefined)
    if (statusCode !== undefined) {
      const rawHeaders = record !== null && record.responseHeaders !== null && typeof record.responseHeaders === 'object'
        ? record.responseHeaders as Record<string, unknown>
        : null
      const readHeader = (name: string): string | undefined => {
        if (rawHeaders === null) return undefined
        const value = rawHeaders[name.toLowerCase()] ?? rawHeaders[name]
        if (Array.isArray(value)) return value.join(', ')
        return typeof value === 'string' ? value : undefined
      }
      if (rawHeaders !== null && isAccessChallengeParts(statusCode, readHeader)) {
        throw new HostError('access-required', `HTTP ${statusCode}`, { accessRefresh: sentAccessToken(auth) })
      }
      if (statusCode === 401) throw new HostError('auth-failed', `HTTP ${statusCode}`)
      if (statusCode === 403) throw new HostError('forbidden', `HTTP ${statusCode}`)
      if (statusCode === 404) throw new HostError('not-found', `HTTP ${statusCode}`)
      throw new HostError('http', `HTTP ${statusCode}`)
    }
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError' || /timed out/i.test(message))) {
      throw new HostError('timeout', '')
    }
    throw toHostError(error)
  }
  const streamId = randomUUID()
  const listeners = new Map<string, Set<(value?: unknown) => void>>()
  const emit = (event: string, value?: unknown): void => {
    const set = listeners.get(event)
    if (set === undefined) return
    for (const handler of [...set]) {
      try { handler(value) } catch { /* subscriber failure stays with the subscriber */ }
    }
  }
  const onAbort = (): void => {
    try { socket.close() } catch { /* already closed */ }
  }
  const removeAbort = (): void => {
    if (signal !== undefined) signal.removeEventListener('abort', onAbort)
  }
  socket.on('close', () => {
    removeAbort()
    emit('close')
  })
  socket.on('message', (text) => {
    if (typeof text !== 'string') return
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return
    }
    if (!isRecord(parsed) || parsed.streamId !== streamId) return
    const frame = parsed as RemoteStreamServerMessage
    if (frame.type === 'item') {
      emit('item', frame.value)
    } else if (frame.type === 'error') {
      const error: Record<string, unknown> = isRecord(frame.error)
        ? frame.error as unknown as Record<string, unknown>
        : {}
      const code = typeof error.code === 'string' ? error.code : 'remote-error'
      const message = typeof error.message === 'string' ? error.message : ''
      const details = ('details' in error ? error.details : {}) as object
      emit('error', new HostError('remote-error', message === '' ? code : `${code}: ${message}`, {
        remote: { code, message, details },
      }))
    } else if (frame.type === 'end') {
      emit('end')
    }
  })
  if (signal !== undefined) {
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    const openMessage: RemoteStreamClientMessage = {
      type: 'open',
      streamId,
      endpoint,
      payload: { args },
    }
    socket.sendText(JSON.stringify(openMessage))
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
      removeAbort()
      const cancelMessage: RemoteStreamClientMessage = { type: 'cancel', streamId }
      try { socket.sendText(JSON.stringify(cancelMessage)) } catch { /* socket already closing */ }
      socket.close()
    },
    sendItem(value) {
      if (socket.closed) throw new HostError('not-connected', 'stream socket is closed')
      try {
        const itemMessage: RemoteStreamClientMessage = { type: 'item', streamId, value }
        socket.sendText(JSON.stringify(itemMessage))
      } catch (error) {
        throw toHostError(error)
      }
    },
    sendEnd() {
      if (socket.closed) throw new HostError('not-connected', 'stream socket is closed')
      try {
        const endMessage: RemoteStreamClientMessage = { type: 'end', streamId }
        socket.sendText(JSON.stringify(endMessage))
      } catch (error) {
        throw toHostError(error)
      }
    },
  }
}

export async function followSessionStatus(
  base: string,
  auth: RemoteAuth,
  cookie: string,
  signal: AbortSignal | undefined,
): Promise<StatusStream> {
  return followStream(base, auth, cookie, 'sessionStatus/follow', {}, signal)
}

export async function followSession(
  base: string,
  auth: RemoteAuth,
  cookie: string,
  sessionId: string,
  signal: AbortSignal | undefined,
): Promise<StatusStream> {
  const request: SessionFollowRequest = {
    address: { kind: 'session', sessionId: sessionId as SessionId },
    activate: true,
    assistantStream: true,
  }
  return followStream(base, auth, cookie, 'session/follow', {
    request,
  }, signal)
}
