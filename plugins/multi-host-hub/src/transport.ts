/**
 * Browser transport router that lets remote DSH Sessions open in the built-in
 * conversation UI. It wraps the client's `__DSH_TRANSPORT__` fetch and
 * `/api/remote.mux` WebSocket, routing virtual Session ids to the hub.
 */
import { VIRTUAL_SESSION_PREFIX, parseVirtualSessionId, virtualSessionId } from './virtual-session.js'

export { VIRTUAL_SESSION_PREFIX, parseVirtualSessionId, virtualSessionId }

export const ID_KEYS = ['sessionId', 'agentId', 'parentSessionId', 'childSessionId', 'parentSession', 'workspaceFileScopeId'] as const
const ID_KEY_SET: ReadonlySet<string> = new Set(ID_KEYS)

const MAX_SESSIONS_PER_HOST = 500
const API_MARKER = '/api/'

type FetchLike = (input: any, init?: RequestInit) => Promise<Response>
type WebSocketConstructor = new (url: string) => any

export interface TransportRouterOptions {
  fetch?: FetchLike
  WebSocket?: WebSocketConstructor
  baseURI?: string
  apiRoot?: string
  eventsRefreshMs?: number
  eventsRetryMs?: number
  eventsRetryMaxMs?: number
  eventsHostsTimeoutMs?: number
  sessionsTimeoutMs?: number
}

export interface TransportRouter {
  fetch: (input: any, init?: RequestInit) => Promise<Response>
  createWebSocket: (url: string) => any
}

interface VirtualRef {
  hostId: string
  sessionId: string
}

interface ClientRequestEnvelope {
  rpcId: string
  method: string
  payload: unknown
}

interface RemoteStreamEntry {
  controller: AbortController
  cancelled: boolean
  closed: boolean
}

interface EventMapEntry {
  hostId: string
  connectionId: string
  remoteClientId: string
  remoteEventId: string
}

interface RemoteEventConnection {
  hostId: string
  connectionId: string
  controller: AbortController
  remoteClientId: string | null
  pending: unknown[]
  closed: boolean
}

interface RemoteEventHost {
  hostId: string
  streamId: string
  entry: RemoteEventConnection | null
  retryTimer: ReturnType<typeof setTimeout> | null
  retryDelayMs: number
  stopped: boolean
}

const MAX_REMOTE_EVENT_PENDING = 1000

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSubagentCatalogRecord(value: unknown): boolean {
  return isRecord(value) && value.type === 'event' && isRecord(value.event) && value.event.type === 'subagent/catalog'
}

function stripSubagentData(value: unknown): unknown {
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const item of value) {
      if (isSubagentCatalogRecord(item)) continue
      out.push(stripSubagentData(item))
    }
    return out
  }
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (key === 'subagentCatalog') continue
    out[key] = stripSubagentData(raw)
  }
  return out
}

function combineSignalWithTimeout(signal: AbortSignal | null | undefined, timeoutMs: number): AbortSignal | undefined {
  const signals: AbortSignal[] = []
  if (signal !== undefined && signal !== null) signals.push(signal)
  if (Number.isFinite(timeoutMs) && timeoutMs > 0 && typeof AbortSignal.timeout === 'function') {
    signals.push(AbortSignal.timeout(timeoutMs))
  }
  if (signals.length === 0) return undefined
  if (signals.length === 1) return signals[0]
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals)
  return signals[0]
}

function retryableStreamStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429
}

function randomConnectionId(): string {
  const globals = globalThis as { crypto?: { randomUUID?: () => string } }
  const uuid = typeof globals.crypto?.randomUUID === 'function'
    ? globals.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `mhh-events-${uuid}`
}

function syntheticEventId(hostId: string, remoteEventId: string): string {
  return `mhh:${hostId}:${remoteEventId}`
}

function resolveUrl(input: any, baseURI: string): URL {
  if (input instanceof URL) return input
  if (typeof input === 'string') return new URL(input, baseURI)
  if (isRecord(input) && typeof input.url === 'string') return new URL(input.url, baseURI)
  throw new TypeError('unsupported fetch input')
}

function endpointFromPathname(pathname: string): string | null {
  const index = pathname.indexOf(API_MARKER)
  if (index === -1) return null
  const endpoint = pathname.slice(index + API_MARKER.length)
  if (endpoint === '') return null
  try {
    return decodeURIComponent(endpoint)
  } catch {
    return endpoint
  }
}

/** Extract the endpoint after `/api/` from a request URL. */
export function parseApiEndpoint(input: string | URL): string | null {
  try {
    const url = input instanceof URL ? input : new URL(input, 'http://localhost/')
    return endpointFromPathname(url.pathname)
  } catch {
    return null
  }
}

function parseClientRequest(init: RequestInit | undefined): ClientRequestEnvelope | null {
  const body = init?.body
  if (typeof body !== 'string') return null
  let message: unknown
  try {
    message = JSON.parse(body)
  } catch {
    return null
  }
  if (!isRecord(message) || message.type !== 'client-request') return null
  if (typeof message.rpcId !== 'string' || message.rpcId === '') return null
  if (typeof message.method !== 'string' || message.method === '') return null
  return { rpcId: message.rpcId, method: message.method, payload: message.payload }
}

function collectVirtualRefs(value: unknown, out: VirtualRef[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectVirtualRefs(item, out)
    return
  }
  if (!isRecord(value)) return
  for (const [key, raw] of Object.entries(value)) {
    if (ID_KEY_SET.has(key)) {
      if (typeof raw === 'string') {
        const parsed = parseVirtualSessionId(raw)
        if (parsed !== null) out.push(parsed)
      } else if (Array.isArray(raw)) {
        for (const item of raw) {
          if (typeof item !== 'string') continue
          const parsed = parseVirtualSessionId(item)
          if (parsed !== null) out.push(parsed)
        }
      }
    }
    collectVirtualRefs(raw, out)
  }
}

function rewriteVirtualToRaw(value: unknown, hostId: string): any {
  if (Array.isArray(value)) return value.map(item => rewriteVirtualToRaw(item, hostId))
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (ID_KEY_SET.has(key)) {
      if (typeof raw === 'string') {
        const parsed = parseVirtualSessionId(raw)
        out[key] = parsed !== null && parsed.hostId === hostId ? parsed.sessionId : raw
      } else if (Array.isArray(raw)) {
        out[key] = raw.map((item) => {
          if (typeof item !== 'string') return rewriteVirtualToRaw(item, hostId)
          const parsed = parseVirtualSessionId(item)
          return parsed !== null && parsed.hostId === hostId ? parsed.sessionId : item
        })
      } else {
        out[key] = rewriteVirtualToRaw(raw, hostId)
      }
    } else {
      out[key] = rewriteVirtualToRaw(raw, hostId)
    }
  }
  return out
}

function toVirtualId(hostId: string, raw: string): string {
  if (raw === '' || raw.startsWith(VIRTUAL_SESSION_PREFIX)) return raw
  const virtual = virtualSessionId(hostId, raw)
  return virtual === '' ? raw : virtual
}

function virtualizeResponse(value: unknown, hostId: string): unknown {
  if (Array.isArray(value)) {
    return value
      .filter(item => !isSubagentCatalogRecord(item))
      .map(item => virtualizeResponse(item, hostId))
  }
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (key === 'subagentCatalog') continue
    if (ID_KEY_SET.has(key)) {
      if (typeof raw === 'string') {
        out[key] = toVirtualId(hostId, raw)
      } else if (Array.isArray(raw)) {
        out[key] = raw.map(item => (typeof item === 'string' ? toVirtualId(hostId, item) : virtualizeResponse(item, hostId)))
      } else {
        out[key] = virtualizeResponse(raw, hostId)
      }
    } else {
      out[key] = virtualizeResponse(raw, hostId)
    }
  }
  return out
}

function virtualizeStreamValue(value: unknown, hostId: string): unknown {
  if (!isRecord(value) || typeof value.type !== 'string') return value
  if (value.type === 'snapshot') {
    if (!isRecord(value.header)) return stripSubagentData(value)
    const header: Record<string, unknown> = { ...value.header }
    if (typeof header.id === 'string') header.id = toVirtualId(hostId, header.id)
    for (const key of ID_KEYS) {
      if (typeof header[key] === 'string') header[key] = toVirtualId(hostId, header[key] as string)
    }
    return stripSubagentData({ ...value, header })
  }
  if (value.type === 'event') {
    if (!isRecord(value.event)) return value
    if (value.event.type === 'subagent/catalog') return undefined
    return stripSubagentData({ ...value, event: virtualizeResponse(value.event, hostId) })
  }
  return value
}

function normalizeRpcError(raw: unknown, fallbackCode: string, fallbackMessage: string): { code: string; message: string; details: Record<string, unknown> } {
  const record = isRecord(raw) ? raw : {}
  const code = typeof record.code === 'string' && record.code !== '' ? record.code : fallbackCode
  const message = typeof record.message === 'string' && record.message !== ''
    ? record.message
    : typeof record.detail === 'string' && record.detail !== ''
      ? record.detail
      : fallbackMessage
  const details = isRecord(record.details) ? record.details : {}
  return { code, message, details }
}

function failureResult(code: string, message: string, details: Record<string, unknown> = {}): { ok: false; error: { code: string; message: string; details: Record<string, unknown> } } {
  return { ok: false, error: { code, message, details } }
}

function virtualizeRpcError(
  error: { code: string; message: string; details: Record<string, unknown> },
  hostId: string,
): { code: string; message: string; details: Record<string, unknown> } {
  return { ...error, details: virtualizeResponse(error.details, hostId) as Record<string, unknown> }
}

function responseHeaders(source: Headers): Headers {
  const headers = new Headers(source)
  headers.delete('content-length')
  headers.delete('content-encoding')
  headers.delete('transfer-encoding')
  return headers
}

function rebuiltResponse(source: Response, text: string): Response {
  if (source.status === 204 || source.status === 304) {
    return new Response(null, { status: source.status, statusText: source.statusText, headers: responseHeaders(source.headers) })
  }
  return new Response(text, { status: source.status, statusText: source.statusText, headers: responseHeaders(source.headers) })
}

function collectRemoteSessionItems(hosts: unknown[]): unknown[] {
  const items: unknown[] = []
  for (const host of hosts) {
    if (!isRecord(host) || typeof host.id !== 'string' || host.id === '' || !Array.isArray(host.items)) continue
    const hostItems: Record<string, unknown>[] = []
    for (const raw of host.items) {
      if (!isRecord(raw) || typeof raw.sessionId !== 'string' || raw.sessionId === '') continue
      if (raw.blank === true) continue
      if (raw.origin === 'subagent' || raw.origin === 'side') continue
      const sessionId = virtualSessionId(host.id, raw.sessionId)
      if (sessionId === '') continue
      const item = stripSubagentData({ ...raw, sessionId }) as Record<string, unknown>
      if (typeof raw.parentSessionId === 'string' && raw.parentSessionId !== '') {
        const parent = virtualSessionId(host.id, raw.parentSessionId)
        if (parent !== '') item.parentSessionId = parent
      }
      hostItems.push(item)
    }
    hostItems.sort((left, right) => {
      const l = typeof left.updatedAt === 'number' && Number.isFinite(left.updatedAt) ? left.updatedAt : 0
      const r = typeof right.updatedAt === 'number' && Number.isFinite(right.updatedAt) ? right.updatedAt : 0
      return r - l
    })
    items.push(...hostItems.slice(0, MAX_SESSIONS_PER_HOST))
  }
  items.sort((left, right) => {
    const l = isRecord(left) && typeof left.updatedAt === 'number' && Number.isFinite(left.updatedAt) ? left.updatedAt : 0
    const r = isRecord(right) && typeof right.updatedAt === 'number' && Number.isFinite(right.updatedAt) ? right.updatedAt : 0
    return r - l
  })
  return items
}

function jsonServerResponse(rpcId: string, result: unknown): Response {
  return new Response(JSON.stringify({ type: 'server-response', rpcId, result }), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/** Create the transport router for the current page. */
export function createTransportRouter(options: TransportRouterOptions = {}): TransportRouter {
  const originalFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const WebSocketImpl = options.WebSocket ?? (globalThis as any).WebSocket
  const configuredBaseURI = typeof options.baseURI === 'string' && options.baseURI !== '' ? options.baseURI : null
  const currentBaseURI = (): string => {
    if (configuredBaseURI !== null) return configuredBaseURI
    if (typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI !== '') return document.baseURI
    return 'http://localhost/'
  }
  const apiRoot = (options.apiRoot ?? '/api/multi-host-hub').replace(/\/+$/, '')
  const hubUrl = (path: string): string => new URL(`${apiRoot}${path}`, currentBaseURI()).href
  const eventsRefreshMs = typeof options.eventsRefreshMs === 'number' && Number.isFinite(options.eventsRefreshMs)
    ? Math.max(0, options.eventsRefreshMs)
    : 15000
  const eventsRetryMs = typeof options.eventsRetryMs === 'number' && Number.isFinite(options.eventsRetryMs)
    ? Math.max(1, options.eventsRetryMs)
    : 2000
  const eventsRetryMaxMs = typeof options.eventsRetryMaxMs === 'number' && Number.isFinite(options.eventsRetryMaxMs)
    ? Math.max(eventsRetryMs, options.eventsRetryMaxMs)
    : Math.max(eventsRetryMs, 30000)
  const sessionsTimeoutMs = typeof options.sessionsTimeoutMs === 'number' && Number.isFinite(options.sessionsTimeoutMs)
    ? Math.max(1, options.sessionsTimeoutMs)
    : 6000
  const eventsHostsTimeoutMs = typeof options.eventsHostsTimeoutMs === 'number' && Number.isFinite(options.eventsHostsTimeoutMs)
    ? Math.max(1, options.eventsHostsTimeoutMs)
    : 5000
  const eventMap = new Map<string, EventMapEntry>()

  const handleSessionList = async (input: any, init: RequestInit | undefined, request: ClientRequestEnvelope): Promise<Response> => {
    const hubSignal = combineSignalWithTimeout(init?.signal, sessionsTimeoutMs)
    const hubItemsPromise = (async (): Promise<unknown[] | null> => {
      try {
        const hubInit: RequestInit = {
          method: 'GET',
          headers: { accept: 'application/json' },
          cache: 'no-store',
        }
        if (hubSignal !== undefined) hubInit.signal = hubSignal
        const response = await originalFetch(hubUrl('/transport/sessions'), hubInit)
        if (!response.ok) return null
        const data: unknown = await response.json()
        if (!isRecord(data) || !Array.isArray(data.hosts)) return null
        return collectRemoteSessionItems(data.hosts)
      } catch {
        return null
      }
    })()
    let local: Response
    let text: string
    try {
      local = await originalFetch(input, init)
      text = await local.text()
    } catch (error) {
      const remoteItems = await hubItemsPromise
      if (remoteItems === null) throw error
      return jsonServerResponse(request.rpcId, { ok: true, value: { items: remoteItems } })
    }
    const remoteItems = await hubItemsPromise
    const localOnly = (): Response => rebuiltResponse(local, text)
    if (!local.ok) return localOnly()
    let envelope: unknown
    try {
      envelope = JSON.parse(text)
    } catch {
      return localOnly()
    }
    if (!isRecord(envelope) || envelope.type !== 'server-response' || envelope.rpcId !== request.rpcId) return localOnly()
    const result = envelope.result
    if (!isRecord(result) || result.ok !== true) return localOnly()
    const value = result.value
    if (!isRecord(value) || !Array.isArray(value.items)) return localOnly()
    if (remoteItems === null) return localOnly()
    const merged = {
      ...envelope,
      rpcId: request.rpcId,
      result: {
        ...result,
        value: { ...value, items: [...value.items, ...remoteItems] },
      },
    }
    return new Response(JSON.stringify(merged), {
      status: local.status,
      statusText: local.statusText,
      headers: responseHeaders(local.headers),
    })
  }

  const callHubRpc = async (
    request: ClientRequestEnvelope,
    hostId: string,
    args: Record<string, unknown>,
    signal: AbortSignal | null | undefined,
    connectionId?: string,
  ): Promise<Response> => {
    let response: Response
    try {
      const body: Record<string, unknown> = { hostId, endpoint: request.method, args }
      if (connectionId !== undefined) body.connectionId = connectionId
      const init: RequestInit = {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      }
      if (signal !== undefined && signal !== null) init.signal = signal
      response = await originalFetch(hubUrl('/transport/rpc'), init)
    } catch (error) {
      if (signal?.aborted === true) throw error
      return jsonServerResponse(request.rpcId, failureResult('mhh/carrier', error instanceof Error ? error.message : String(error)))
    }
    if (!response.ok) {
      let data: unknown = null
      try {
        data = await response.json()
      } catch {
        // The status is enough when the hub body is not JSON.
      }
      const hubError = isRecord(data) && isRecord(data.error) ? data.error : null
      const detail = hubError === null
        ? ''
        : [hubError.code, hubError.message ?? hubError.detail].filter(value => typeof value === 'string' && value !== '').join(': ')
      const code = hubError !== null && typeof hubError.code === 'string' && hubError.code !== ''
        ? hubError.code
        : 'mhh/carrier'
      return jsonServerResponse(request.rpcId, failureResult(code, `HTTP ${response.status}${detail === '' ? '' : `: ${detail}`}`))
    }
    let data: unknown
    try {
      data = await response.json()
    } catch {
      return jsonServerResponse(request.rpcId, failureResult('mhh/carrier', 'invalid hub response'))
    }
    if (!isRecord(data) || typeof data.ok !== 'boolean') {
      return jsonServerResponse(request.rpcId, failureResult('mhh/carrier', 'invalid hub response'))
    }
    if (data.ok === true) {
      return jsonServerResponse(request.rpcId, { ok: true, value: virtualizeResponse(data.value, hostId) })
    }
    return jsonServerResponse(request.rpcId, {
      ok: false,
      error: virtualizeRpcError(normalizeRpcError(data.error, 'remote-error', 'remote call failed'), hostId),
    })
  }

  const handleEventsResult = async (
    input: any,
    init: RequestInit | undefined,
    request: ClientRequestEnvelope,
  ): Promise<Response> => {
    const args = isRecord(request.payload) && isRecord(request.payload.args) ? request.payload.args : null
    if (args === null) return originalFetch(input, init)
    const eventId = args.eventId
    if (typeof eventId !== 'string' || eventId === '') return originalFetch(input, init)
    const entry = eventMap.get(eventId)
    if (entry === undefined) return originalFetch(input, init)
    eventMap.delete(eventId)
    if (entry.remoteClientId === '') {
      return jsonServerResponse(request.rpcId, failureResult('events/unavailable', 'events connection is not ready'))
    }
    const rewritten = {
      clientId: entry.remoteClientId,
      eventId: entry.remoteEventId,
      outcome: args.outcome,
    }
    return callHubRpc(request, entry.hostId, rewritten, init?.signal, entry.connectionId)
  }

  const fetch = async (input: any, init?: RequestInit): Promise<Response> => {
    let endpoint: string | null
    try {
      endpoint = endpointFromPathname(resolveUrl(input, currentBaseURI()).pathname)
    } catch {
      return originalFetch(input, init)
    }
    if (endpoint === null) return originalFetch(input, init)
    const request = parseClientRequest(init)
    if (request === null) return originalFetch(input, init)
    if (request.method === 'session/list') return handleSessionList(input, init, request)
    if (endpoint === '$events/result' && request.method === '$events/result') return handleEventsResult(input, init, request)
    const args = isRecord(request.payload) && isRecord(request.payload.args) ? request.payload.args : null
    if (args === null) return originalFetch(input, init)
    const refs: VirtualRef[] = []
    collectVirtualRefs(args, refs)
    if (refs.length === 0) return originalFetch(input, init)
    const hostIds = new Set(refs.map(ref => ref.hostId))
    if (hostIds.size > 1) {
      return jsonServerResponse(request.rpcId, failureResult('mhh/mixed-hosts', 'virtual session ids from multiple hosts'))
    }
    const hostId = [...hostIds][0] as string
    return callHubRpc(request, hostId, rewriteVirtualToRaw(args, hostId), init?.signal)
  }

  const createMuxSocket = (url: string): any => {
    if (typeof WebSocketImpl !== 'function') throw new TypeError('WebSocket is not available')
    const real = new WebSocketImpl(url)
    const listeners: Record<'open' | 'error' | 'close' | 'message', Array<{ handler: (event: any) => void; once: boolean }>> = {
      open: [],
      error: [],
      close: [],
      message: [],
    }
    const remoteStreams = new Map<string, RemoteStreamEntry>()
    const remoteStreamIds = new Set<string>()
    let socketClosed = false

    const removeListener = (type: keyof typeof listeners, handler: (event: any) => void): void => {
      const list = listeners[type]
      const index = list.findIndex(entry => entry.handler === handler)
      if (index !== -1) list.splice(index, 1)
    }
    const addListener = (type: keyof typeof listeners, handler: (event: any) => void, options?: { once?: boolean }): void => {
      if (typeof handler !== 'function') return
      const list = listeners[type]
      if (list.some(entry => entry.handler === handler)) return
      list.push({ handler, once: options?.once === true })
    }
    const dispatch = (type: keyof typeof listeners, event: any): void => {
      for (const entry of [...listeners[type]]) {
        if (!listeners[type].includes(entry)) continue
        if (entry.once) removeListener(type, entry.handler)
        try {
          entry.handler(event)
        } catch {
          // A listener failure stays with the listener.
        }
      }
    }
    const emitMessage = (frame: unknown): void => {
      if (socketClosed) return
      dispatch('message', { data: JSON.stringify(frame) })
    }
    const abortRemoteStreams = (): void => {
      for (const [streamId, entry] of remoteStreams) {
        entry.closed = true
        remoteStreamIds.delete(streamId)
        try {
          entry.controller.abort()
        } catch {
          // Already aborted.
        }
      }
      remoteStreams.clear()
    }

    const remoteEvents = new Map<string, RemoteEventConnection>()
    const remoteEventHosts = new Map<string, RemoteEventHost>()
    let eventsStreamId: string | null = null
    let localEventsReady = false
    let pendingEventFrames: unknown[] = []
    let eventsRefreshTimer: ReturnType<typeof setInterval> | null = null
    let eventsRefreshPending: number | null = null
    let eventsGeneration = 0
    let eventsHostsController: AbortController | null = null

    const abortEventsHostsRefresh = (): void => {
      const controller = eventsHostsController
      eventsHostsController = null
      if (controller === null) return
      try {
        controller.abort()
      } catch {
        // Already aborted.
      }
    }
    const clearEventState = (): void => {
      if (eventsRefreshTimer !== null) {
        clearInterval(eventsRefreshTimer)
        eventsRefreshTimer = null
      }
      abortEventsHostsRefresh()
      eventsRefreshPending = null
      eventsGeneration += 1
      if (eventsStreamId !== null) remoteStreamIds.delete(eventsStreamId)
      eventsStreamId = null
      localEventsReady = false
      pendingEventFrames = []
    }
    const abortRemoteEvents = (): void => {
      for (const host of [...remoteEventHosts.values()]) stopRemoteEventHost(host, false)
      remoteEventHosts.clear()
      const owned = new Set<string>()
      for (const entry of [...remoteEvents.values()]) {
        owned.add(entry.connectionId)
        entry.closed = true
        try {
          entry.controller.abort()
        } catch {
          // Already aborted.
        }
      }
      remoteEvents.clear()
      for (const [eventId, mapped] of [...eventMap]) {
        if (owned.has(mapped.connectionId)) eventMap.delete(eventId)
      }
    }
    const warnRemoteEvents = (message: string): void => {
      try {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn(`multi-host-hub: ${message}`)
        }
      } catch {
        // Logging must never break the transport.
      }
    }
    const emitEventValue = (value: unknown): void => {
      const streamId = eventsStreamId
      if (streamId === null || socketClosed) return
      const frame = { type: 'item', streamId, value }
      if (localEventsReady) emitMessage(frame)
      else if (pendingEventFrames.length < MAX_REMOTE_EVENT_PENDING) pendingEventFrames.push(frame)
    }
    const flushEventFrames = (): void => {
      if (!localEventsReady || socketClosed) return
      const frames = pendingEventFrames
      pendingEventFrames = []
      for (const frame of frames) emitMessage(frame)
    }
    const clearRemoteEventRetry = (host: RemoteEventHost): void => {
      if (host.retryTimer === null) return
      clearTimeout(host.retryTimer)
      host.retryTimer = null
    }
    const finishRemoteEventConnection = (
      entry: RemoteEventConnection,
      reason: string,
      options: { reconnect?: boolean; notify?: boolean } = {},
    ): void => {
      if (entry.closed) return
      entry.closed = true
      entry.pending = []
      if (remoteEvents.get(entry.connectionId) === entry) remoteEvents.delete(entry.connectionId)
      const cancelled: string[] = []
      for (const [eventId, mapped] of [...eventMap]) {
        if (mapped.connectionId !== entry.connectionId) continue
        eventMap.delete(eventId)
        cancelled.push(eventId)
      }
      if (options.notify !== false) {
        for (const eventId of cancelled) emitEventValue({ type: 'cancel', eventId })
      }
      if (reason !== '') warnRemoteEvents(reason)
      const host = remoteEventHosts.get(entry.hostId)
      if (host !== undefined && host.entry === entry) host.entry = null
      if (options.reconnect !== false && host !== undefined && !host.stopped && !socketClosed && eventsStreamId === host.streamId) {
        scheduleRemoteEventReconnect(host)
      }
    }
    const stopRemoteEventHost = (host: RemoteEventHost, notify: boolean): void => {
      if (host.stopped) return
      host.stopped = true
      clearRemoteEventRetry(host)
      const entry = host.entry
      host.entry = null
      if (entry !== null) {
        finishRemoteEventConnection(entry, '', { reconnect: false, notify })
        try {
          entry.controller.abort()
        } catch {
          // Already aborted.
        }
      }
      remoteEventHosts.delete(host.hostId)
    }
    const scheduleRemoteEventReconnect = (host: RemoteEventHost): void => {
      if (host.stopped || host.retryTimer !== null) return
      const delay = host.retryDelayMs
      host.retryDelayMs = Math.min(eventsRetryMaxMs, host.retryDelayMs * 2)
      host.retryTimer = setTimeout(() => {
        host.retryTimer = null
        if (host.stopped || socketClosed || eventsStreamId !== host.streamId) return
        connectRemoteEventHost(host)
      }, delay)
    }
    const emitRemoteSessionEvent = (entry: RemoteEventConnection, event: string, args: unknown[]): void => {
      if (!event.startsWith('api-session/')) return
      let nextArgs: unknown[]
      if (event === 'api-session/added') {
        const summary = args[0]
        if (!isRecord(summary) || typeof summary.sessionId !== 'string' || summary.sessionId === '') return
        if (summary.blank === true) return
        if (summary.origin === 'subagent' || summary.origin === 'side') return
        nextArgs = [virtualizeResponse(summary, entry.hostId), ...args.slice(1)]
      } else {
        const first = args[0]
        nextArgs = typeof first === 'string' ? [toVirtualId(entry.hostId, first), ...args.slice(1)] : args
      }
      emitEventValue({ type: 'emit', event, args: stripSubagentData(nextArgs) })
    }
    const processRemoteEventValue = (entry: RemoteEventConnection, value: unknown): void => {
      if (entry.closed || socketClosed) return
      if (!isRecord(value) || typeof value.type !== 'string') return
      if (value.type === 'ready') {
        if (entry.remoteClientId !== null) return
        if (typeof value.clientId !== 'string' || value.clientId === '') return
        entry.remoteClientId = value.clientId
        const host = remoteEventHosts.get(entry.hostId)
        if (host !== undefined && host.entry === entry) host.retryDelayMs = eventsRetryMs
        const queued = entry.pending
        entry.pending = []
        for (const queuedValue of queued) processRemoteEventValue(entry, queuedValue)
        return
      }
      if (entry.remoteClientId === null) {
        if (entry.pending.length < MAX_REMOTE_EVENT_PENDING) entry.pending.push(value)
        return
      }
      if (value.type === 'emit') {
        if (typeof value.event !== 'string' || !Array.isArray(value.args)) return
        emitRemoteSessionEvent(entry, value.event, value.args)
        return
      }
      if (value.type === 'waterfall') {
        if (value.event !== 'approval/request' && value.event !== 'user-questions/request') return
        if (typeof value.eventId !== 'string' || value.eventId === '') return
        if (typeof value.agentId !== 'string' || value.agentId === '') return
        const eventId = syntheticEventId(entry.hostId, value.eventId)
        const agentId = toVirtualId(entry.hostId, value.agentId)
        if (agentId === '') return
        eventMap.set(eventId, {
          hostId: entry.hostId,
          connectionId: entry.connectionId,
          remoteClientId: entry.remoteClientId,
          remoteEventId: value.eventId,
        })
        emitEventValue({
          type: 'waterfall',
          event: value.event,
          eventId,
          agentId,
          request: virtualizeResponse(value.request, entry.hostId),
        })
        return
      }
      if (value.type === 'cancel') {
        if (typeof value.eventId !== 'string' || value.eventId === '') return
        const eventId = syntheticEventId(entry.hostId, value.eventId)
        const mapped = eventMap.get(eventId)
        if (mapped === undefined || mapped.connectionId !== entry.connectionId) return
        eventMap.delete(eventId)
        emitEventValue({ type: 'cancel', eventId })
      }
    }

    const connectRemoteEventHost = (host: RemoteEventHost): void => {
      if (host.stopped || host.entry !== null || socketClosed || eventsStreamId !== host.streamId) return
      const streamId = host.streamId
      const hostId = host.hostId
      const connectionId = randomConnectionId()
      const controller = new AbortController()
      const entry: RemoteEventConnection = {
        hostId,
        connectionId,
        controller,
        remoteClientId: null,
        pending: [],
        closed: false,
      }
      host.entry = entry
      remoteEvents.set(connectionId, entry)
      const inactive = (): boolean => entry.closed || socketClosed || eventsStreamId !== streamId
      void (async () => {
        let response: Response
        try {
          response = await originalFetch(hubUrl('/transport/stream'), {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
            body: JSON.stringify({ hostId, endpoint: '$events', args: {}, connectionId }),
            signal: controller.signal,
          })
        } catch (error) {
          if (!inactive()) {
            finishRemoteEventConnection(entry, `events stream for ${hostId} failed: ${error instanceof Error ? error.message : String(error)}`)
          }
          return
        }
        if (inactive()) {
          try {
            await response.body?.cancel()
          } catch {
            // The body is already released.
          }
          return
        }
        if (!response.ok) {
          let detail = `HTTP ${response.status}`
          try {
            const data: unknown = await response.json()
            if (isRecord(data) && isRecord(data.error)) {
              const code = typeof data.error.code === 'string' ? data.error.code : ''
              const message = typeof data.error.message === 'string'
                ? data.error.message
                : typeof data.error.detail === 'string' ? data.error.detail : ''
              const combined = [code, message].filter(part => part !== '').join(': ')
              if (combined !== '') detail = `${detail}: ${combined}`
            }
          } catch {
            // The status is enough when the hub body is not JSON.
          }
          if (!inactive()) finishRemoteEventConnection(entry, `events stream for ${hostId} failed: ${detail}`)
          return
        }
        if (response.body === null) {
          if (!inactive()) finishRemoteEventConnection(entry, `events stream for ${hostId} ended`)
          return
        }
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let stop = false
        const processLine = (line: string): void => {
          const trimmed = line.trim()
          if (trimmed === '') return
          let frame: unknown
          try {
            frame = JSON.parse(trimmed)
          } catch {
            return
          }
          if (!isRecord(frame) || typeof frame.type !== 'string') return
          if (frame.type === 'item') {
            if (!('value' in frame)) return
            processRemoteEventValue(entry, frame.value)
          } else if (frame.type === 'error') {
            stop = true
            const code = isRecord(frame.error) && typeof frame.error.code === 'string' ? frame.error.code : ''
            const message = isRecord(frame.error) && typeof frame.error.message === 'string' ? frame.error.message : ''
            const detail = [code, message].filter(part => part !== '').join(': ')
            finishRemoteEventConnection(entry, `events stream for ${hostId} failed${detail === '' ? '' : `: ${detail}`}`)
          } else if (frame.type === 'end') {
            stop = true
            finishRemoteEventConnection(entry, `events stream for ${hostId} ended`)
          }
        }
        try {
          while (!stop) {
            const chunk = await reader.read()
            if (chunk.done) break
            if (chunk.value !== undefined) buffer += decoder.decode(chunk.value, { stream: true })
            let newline = buffer.indexOf('\n')
            while (newline !== -1) {
              const line = buffer.slice(0, newline)
              buffer = buffer.slice(newline + 1)
              processLine(line)
              if (stop) break
              newline = buffer.indexOf('\n')
            }
            if (inactive()) break
          }
          if (!stop && !inactive()) {
            buffer += decoder.decode()
            if (buffer.trim() !== '') processLine(buffer)
          }
        } catch (error) {
          if (!inactive() && !stop) {
            finishRemoteEventConnection(entry, `events stream for ${hostId} failed: ${error instanceof Error ? error.message : String(error)}`)
          }
        } finally {
          try {
            await reader.cancel()
          } catch {
            // The reader is already released.
          }
        }
        if (!inactive() && !stop) finishRemoteEventConnection(entry, `events stream for ${hostId} ended`)
      })()
    }

    const reconcileRemoteEventHosts = (streamId: string, hostIds: string[]): void => {
      if (socketClosed || eventsStreamId !== streamId) return
      const desired = new Set(hostIds)
      for (const [hostId, host] of [...remoteEventHosts]) {
        if (host.streamId === streamId && desired.has(hostId)) continue
        stopRemoteEventHost(host, true)
      }
      for (const hostId of hostIds) {
        if (remoteEventHosts.has(hostId)) continue
        const host: RemoteEventHost = {
          hostId,
          streamId,
          entry: null,
          retryTimer: null,
          retryDelayMs: eventsRetryMs,
          stopped: false,
        }
        remoteEventHosts.set(hostId, host)
        connectRemoteEventHost(host)
      }
    }

    const startRemoteEvents = (streamId: string): void => {
      const generation = ++eventsGeneration
      const refresh = (): void => {
        if (socketClosed || eventsStreamId !== streamId || eventsGeneration !== generation) return
        if (eventsRefreshPending === generation) return
        eventsRefreshPending = generation
        const controller = new AbortController()
        eventsHostsController = controller
        const signal = combineSignalWithTimeout(controller.signal, eventsHostsTimeoutMs)
        void (async () => {
          try {
            let hostIds: string[] | null = null
            try {
              const init: RequestInit = {
                method: 'GET',
                headers: { accept: 'application/json' },
                cache: 'no-store',
              }
              if (signal !== undefined) init.signal = signal
              const response = await originalFetch(hubUrl('/hosts'), init)
              if (!response.ok) {
                warnRemoteEvents(`could not list hosts for events stream: HTTP ${response.status}`)
              } else {
                const data: unknown = await response.json()
                if (isRecord(data) && Array.isArray(data.hosts)) {
                  const seen = new Set<string>()
                  hostIds = []
                  for (const host of data.hosts) {
                    if (!isRecord(host) || typeof host.id !== 'string' || host.id === '') continue
                    if (seen.has(host.id)) continue
                    seen.add(host.id)
                    hostIds.push(host.id)
                  }
                }
              }
            } catch (error) {
              if (!socketClosed && eventsStreamId === streamId && eventsGeneration === generation) {
                warnRemoteEvents(`could not list hosts for events stream: ${error instanceof Error ? error.message : String(error)}`)
              }
            }
            if (socketClosed || eventsStreamId !== streamId || eventsGeneration !== generation) return
            if (hostIds !== null) reconcileRemoteEventHosts(streamId, hostIds)
          } finally {
            if (eventsHostsController === controller) eventsHostsController = null
            if (eventsRefreshPending === generation) eventsRefreshPending = null
          }
        })()
      }
      refresh()
      if (eventsRefreshMs > 0) eventsRefreshTimer = setInterval(refresh, eventsRefreshMs)
    }

    const startRemoteStream = (streamId: string, hostId: string, endpoint: string, args: Record<string, unknown>): void => {
      const controller = new AbortController()
      const entry: RemoteStreamEntry = { controller, cancelled: false, closed: false }
      remoteStreams.set(streamId, entry)
      remoteStreamIds.add(streamId)
      const finish = (): void => {
        if (remoteStreams.get(streamId) === entry) {
          remoteStreams.delete(streamId)
          remoteStreamIds.delete(streamId)
        }
      }
      const inactive = (): boolean => entry.cancelled || entry.closed || socketClosed
      const sendFrame = (frame: unknown): void => {
        if (inactive()) return
        emitMessage(frame)
      }
      void (async () => {
        let response: Response
        try {
          response = await originalFetch(hubUrl('/transport/stream'), {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
            body: JSON.stringify({ hostId, endpoint, args }),
            signal: controller.signal,
          })
        } catch (error) {
          if (inactive()) {
            finish()
            return
          }
          sendFrame({ type: 'end', streamId })
          finish()
          return
        }
        if (inactive()) {
          try {
            await response.body?.cancel()
          } catch {
            // The body is already released.
          }
          finish()
          return
        }
        if (!response.ok) {
          if (retryableStreamStatus(response.status)) {
            try {
              await response.body?.cancel()
            } catch {
              // The body is already released.
            }
            if (!inactive()) sendFrame({ type: 'end', streamId })
            finish()
            return
          }
          let data: unknown = null
          try {
            data = await response.json()
          } catch {
            // The status is enough when the hub body is not JSON.
          }
          if (inactive()) {
            finish()
            return
          }
          const hubError = isRecord(data) && isRecord(data.error) ? data.error : null
          sendFrame({
            type: 'error',
            streamId,
            error: virtualizeRpcError(normalizeRpcError(hubError, 'mhh/carrier', `HTTP ${response.status}`), hostId),
          })
          finish()
          return
        }
        if (response.body === null) {
          sendFrame({ type: 'end', streamId })
          finish()
          return
        }
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let terminal = false
        let stop = false
        const processLine = (line: string): void => {
          const trimmed = line.trim()
          if (trimmed === '') return
          let frame: unknown
          try {
            frame = JSON.parse(trimmed)
          } catch {
            return
          }
          if (!isRecord(frame) || typeof frame.type !== 'string') return
          if (frame.type === 'item') {
            if (!('value' in frame)) return
            const value = virtualizeStreamValue(frame.value, hostId)
            if (value === undefined) return
            sendFrame({ type: 'item', streamId, value })
          } else if (frame.type === 'error') {
            terminal = true
            stop = true
            sendFrame({
              type: 'error',
              streamId,
              error: virtualizeRpcError(normalizeRpcError(frame.error, 'mhh/carrier', 'remote stream failed'), hostId),
            })
          } else if (frame.type === 'end') {
            terminal = true
            stop = true
            sendFrame({ type: 'end', streamId })
          }
        }
        try {
          while (!stop) {
            const chunk = await reader.read()
            if (chunk.done) break
            if (chunk.value !== undefined) buffer += decoder.decode(chunk.value, { stream: true })
            let newline = buffer.indexOf('\n')
            while (newline !== -1) {
              const line = buffer.slice(0, newline)
              buffer = buffer.slice(newline + 1)
              processLine(line)
              if (stop) break
              newline = buffer.indexOf('\n')
            }
            if (inactive()) break
          }
          if (!stop && !inactive()) {
            buffer += decoder.decode()
            if (buffer.trim() !== '') processLine(buffer)
          }
        } catch (error) {
          if (!inactive() && !terminal) {
            terminal = true
            sendFrame({ type: 'end', streamId })
          }
        } finally {
          try {
            await reader.cancel()
          } catch {
            // The reader is already released.
          }
        }
        if (terminal || stop) {
          try {
            controller.abort()
          } catch {
            // Already aborted.
          }
        } else if (!inactive()) {
          sendFrame({ type: 'end', streamId })
        }
        finish()
      })()
    }

    const send = (data: any): void => {
      if (typeof data !== 'string') {
        real.send(data)
        return
      }
      let message: unknown
      try {
        message = JSON.parse(data)
      } catch {
        real.send(data)
        return
      }
      if (!isRecord(message) || typeof message.type !== 'string') {
        real.send(data)
        return
      }
      if (message.type === 'cancel') {
        if (typeof message.streamId === 'string' && message.streamId === eventsStreamId) {
          abortRemoteEvents()
          clearEventState()
          real.send(data)
          return
        }
        if (typeof message.streamId === 'string') {
          const entry = remoteStreams.get(message.streamId)
          if (entry !== undefined) {
            entry.cancelled = true
            remoteStreams.delete(message.streamId)
            remoteStreamIds.delete(message.streamId)
            try {
              entry.controller.abort()
            } catch {
              // Already aborted.
            }
            return
          }
          if (remoteStreamIds.has(message.streamId)) return
        }
        real.send(data)
        return
      }
      if (message.type === 'open' && message.endpoint === '$events') {
        const streamId = message.streamId
        const payload = message.payload
        if (typeof streamId !== 'string' || streamId === '' || !isRecord(payload) || !isRecord(payload.args)) {
          real.send(data)
          return
        }
        if (eventsStreamId !== null && eventsStreamId !== streamId) {
          try {
            real.send(JSON.stringify({ type: 'cancel', streamId: eventsStreamId }))
          } catch {
            // The socket is already closing.
          }
        }
        abortRemoteEvents()
        clearEventState()
        eventsStreamId = streamId
        localEventsReady = false
        pendingEventFrames = []
        remoteStreamIds.add(streamId)
        real.send(data)
        startRemoteEvents(streamId)
        return
      }
      if (message.type === 'open') {
        const streamId = message.streamId
        const endpoint = message.endpoint
        const payload = message.payload
        const args = isRecord(payload) && isRecord(payload.args) ? payload.args : null
        if (typeof streamId !== 'string' || streamId === '' || typeof endpoint !== 'string' || args === null) {
          real.send(data)
          return
        }
        const refs: VirtualRef[] = []
        collectVirtualRefs(args, refs)
        if (refs.length === 0) {
          real.send(data)
          return
        }
        const hostIds = new Set(refs.map(ref => ref.hostId))
        if (hostIds.size > 1) {
          emitMessage({
            type: 'error',
            streamId,
            error: { code: 'mhh/mixed-hosts', message: 'virtual session ids from multiple hosts', details: {} },
          })
          return
        }
        remoteStreamIds.add(streamId)
        const hostId = [...hostIds][0] as string
        const existing = remoteStreams.get(streamId)
        if (existing !== undefined) {
          existing.cancelled = true
          try {
            existing.controller.abort()
          } catch {
            // Already aborted.
          }
          remoteStreams.delete(streamId)
        }
        startRemoteStream(streamId, hostId, endpoint, rewriteVirtualToRaw(args, hostId))
        return
      }
      if ((message.type === 'item' || message.type === 'end') && typeof message.streamId === 'string') {
        if (eventsStreamId !== null && message.streamId === eventsStreamId) {
          real.send(data)
          return
        }
        if (remoteStreams.has(message.streamId) || remoteStreamIds.has(message.streamId)) return
      }
      real.send(data)
    }

    const handleRealMessage = (event: any): void => {
      const data = event?.data
      let localReady = false
      if (typeof data === 'string' && eventsStreamId !== null) {
        try {
          const frame = JSON.parse(data)
          if (isRecord(frame) && frame.type === 'item' && frame.streamId === eventsStreamId
            && isRecord(frame.value) && frame.value.type === 'ready') {
            localReady = true
          }
        } catch {
          // Non-JSON frames are forwarded unchanged.
        }
      }
      dispatch('message', { data })
      if (localReady && !localEventsReady && eventsStreamId !== null) {
        localEventsReady = true
        flushEventFrames()
      }
    }

    if (typeof real.addEventListener === 'function') {
      real.addEventListener('open', (event: any) => dispatch('open', event ?? {}))
      real.addEventListener('message', handleRealMessage)
      real.addEventListener('error', (event: any) => dispatch('error', event ?? {}))
      real.addEventListener('close', (event: any) => {
        socketClosed = true
        abortRemoteStreams()
        abortRemoteEvents()
        clearEventState()
        dispatch('close', event ?? {})
      })
    } else {
      real.onopen = (event: any) => dispatch('open', event ?? {})
      real.onmessage = handleRealMessage
      real.onerror = (event: any) => dispatch('error', event ?? {})
      real.onclose = (event: any) => {
        socketClosed = true
        abortRemoteStreams()
        abortRemoteEvents()
        clearEventState()
        dispatch('close', event ?? {})
      }
    }

    return {
      get readyState() {
        return real.readyState
      },
      send,
      close(code?: number, reason?: string) {
        socketClosed = true
        abortRemoteStreams()
        abortRemoteEvents()
        clearEventState()
        try {
          if (code === undefined) real.close()
          else real.close(code, reason)
        } catch {
          // The socket is already closed.
        }
      },
      addEventListener(type: string, handler: (event: any) => void, options?: { once?: boolean }) {
        if (type in listeners) addListener(type as keyof typeof listeners, handler, options)
      },
      removeEventListener(type: string, handler: (event: any) => void) {
        if (type in listeners) removeListener(type as keyof typeof listeners, handler)
      },
    }
  }

  const createWebSocket = (url: string): any => {
    let parsed: URL | null = null
    try {
      parsed = new URL(url, currentBaseURI())
    } catch {
      parsed = null
    }
    const isMux = parsed !== null && (parsed.pathname === '/api/remote.mux' || parsed.pathname.endsWith('/api/remote.mux'))
    if (!isMux || typeof WebSocketImpl !== 'function') return new WebSocketImpl(url)
    return createMuxSocket(url)
  }

  return { fetch, createWebSocket }
}

/** Install the router into `__DSH_TRANSPORT__` unless a transport already exists. */
export function installTransport(options: TransportRouterOptions = {}): TransportRouter | null {
  const globals = globalThis as { __DSH_TRANSPORT__?: unknown; __DSH_MULTI_HOST_TRANSPORT__?: unknown }
  if (globals.__DSH_TRANSPORT__ !== undefined) return null
  const router = createTransportRouter(options)
  globals.__DSH_TRANSPORT__ = { fetch: router.fetch, createWebSocket: router.createWebSocket }
  globals.__DSH_MULTI_HOST_TRANSPORT__ = true
  return router
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  installTransport()
}
