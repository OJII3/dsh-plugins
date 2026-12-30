import { readFileSync } from 'node:fs'
import z from '@deepseek-ai/schemastery'
import type { HostConnectionFetch } from '@deepseek-ai/dsh-client-connection'
import {
  AGGREGATE_CACHE_MS,
  ERROR_CODES,
  MAX_UPLOAD_MEDIA_TYPE_LENGTH,
  MAX_UPLOAD_NAME_LENGTH,
  MUTATING_ENDPOINTS,
  isAllowedRpcEndpoint,
  isAllowedStreamEndpoint,
  normalizeUploadParam,
} from '../protocol/contracts.js'
import type { TransportSessionsBody, TransportSessionsHost } from '../protocol/contracts.js'
import {
  TRANSPORT_RPC_PATH,
  TRANSPORT_SESSIONS_PATH,
  TRANSPORT_STREAM_END_PATH,
  TRANSPORT_STREAM_ITEM_PATH,
  TRANSPORT_STREAM_PATH,
  TRANSPORT_UPLOAD_PATH,
} from '../protocol/routes.js'
import { REMOTE_EVENT_RESULT_ENDPOINT, REMOTE_EVENT_STREAM_ENDPOINT } from '../protocol/wire.js'
import { HostError, HubError, sessionFailureStatus, toHostError } from '../protocol/errors.js'
import type { RemoteRpcResult } from '../protocol/errors.js'
import {
  errorResponse,
  isRecord,
  jsonResponse,
  normalizeConnectionId,
  normalizeHostId,
  normalizeSessionId,
} from '../protocol/http.js'
import type { MultiHostHub, MultiHostRemote, StatusStream } from '../protocol/service.js'

const MAX_TRANSPORT_RPC_BYTES = 1024 * 1024
const MAX_TRANSPORT_STREAM_BYTES = 256 * 1024
const MAX_TRANSPORT_STREAM_ITEM_BYTES = 256 * 1024
const MAX_TRANSPORT_PENDING_FRAMES = 1000
const DEFAULT_TRANSPORT_SESSIONS_TIMEOUT_MS = 2500
const DEFAULT_TRANSPORT_SESSIONS_MAX_PER_HOST = 10000

interface TransportStreamConnection {
  hostId: string
  connectionId: string
  stream: StatusStream
}

/** Stable plugin name. */
export const name = 'multi-host-hub-transport'

/** Host services required by the transport row. */
export const inject = ['connection', 'multiHostHub']

/** Transport row settings; the core hub does not read them. */
export interface Config {
  transportSessionsMaxPerHost?: number
  transportSessionsTimeoutMs?: number
}

/** Runtime schema for the transport row settings. */
export const Config: z<Config> = z.object({
  transportSessionsMaxPerHost: z.natural().min(1).default(DEFAULT_TRANSPORT_SESSIONS_MAX_PER_HOST),
  transportSessionsTimeoutMs: z.natural().min(1).default(DEFAULT_TRANSPORT_SESSIONS_TIMEOUT_MS),
})

interface TransportContext {
  logger?: { warn: (...args: unknown[]) => void }
  connection: {
    fetch: HostConnectionFetch
  }
  multiHostHub: MultiHostHub
  effect(fn: () => unknown, label?: string): unknown
  on(event: string, handler: (...args: any[]) => void, options?: { prepend?: boolean }): unknown
}

interface ResolvedConfig {
  sessionsMaxPerHost: number
  sessionsTimeoutMs: number
}

function resolveConfig(config: Config | undefined): ResolvedConfig {
  const timeoutRaw = config?.transportSessionsTimeoutMs
  const maxRaw = config?.transportSessionsMaxPerHost
  return {
    sessionsTimeoutMs: typeof timeoutRaw === 'number' && Number.isFinite(timeoutRaw)
      ? Math.max(1, timeoutRaw)
      : DEFAULT_TRANSPORT_SESSIONS_TIMEOUT_MS,
    sessionsMaxPerHost: typeof maxRaw === 'number' && Number.isFinite(maxRaw)
      ? Math.max(1, Math.floor(maxRaw))
      : DEFAULT_TRANSPORT_SESSIONS_MAX_PER_HOST,
  }
}

export function apply(ctx: TransportContext, config: Config = {}): void {
  const { sessionsTimeoutMs, sessionsMaxPerHost } = resolveConfig(config)
  const hub = ctx.multiHostHub

  let sessionsCache: { at: number; body: TransportSessionsBody } | null = null
  let sessionsInFlight: Promise<TransportSessionsBody> | null = null
  let sessionsGeneration = 0
  let disposed = false
  const streamConnections = new Map<string, TransportStreamConnection>()
  const openStreams = new Set<{ stop: () => void }>()

  function clearSessionsCache(): void {
    sessionsCache = null
    sessionsGeneration += 1
  }

  const unsubscribe = hub.onInvalidate(clearSessionsCache)

  async function remoteFor(hostId: string): Promise<MultiHostRemote | null> {
    const direct = hub.remote(hostId)
    if (direct !== null) return direct
    await hub.refreshHosts()
    return hub.remote(hostId)
  }

  async function computeSessions(): Promise<TransportSessionsBody> {
    const currentHosts = [...hub.hosts()]
    const entries = await Promise.all(currentHosts.map(async (host): Promise<TransportSessionsHost> => {
      const remote = hub.remote(host.id)
      if (remote === null) {
        return { id: host.id, name: host.name, items: [], error: { code: 'unreachable', detail: 'monitor unavailable' } }
      }
      const signal = AbortSignal.timeout(sessionsTimeoutMs)
      try {
        const rows = await remote.listSessions(signal)
        return { id: host.id, name: host.name, items: rows.slice(0, sessionsMaxPerHost), error: null }
      } catch (error) {
        const failure = toHostError(error)
        return { id: host.id, name: host.name, items: [], error: { code: failure.code, detail: failure.detail } }
      }
    }))
    return { hosts: entries }
  }

  async function sessions(): Promise<TransportSessionsBody> {
    const cached = sessionsCache
    if (cached !== null && Date.now() - cached.at < AGGREGATE_CACHE_MS) return cached.body
    if (sessionsInFlight !== null) return sessionsInFlight
    const generation = sessionsGeneration
    let pending: Promise<TransportSessionsBody>
    pending = computeSessions()
      .then((body) => {
        if (!disposed && sessionsGeneration === generation) sessionsCache = { at: Date.now(), body }
        return body
      })
      .finally(() => {
        if (sessionsInFlight === pending) sessionsInFlight = null
      })
    sessionsInFlight = pending
    return pending
  }

  async function handleTransportSessions(request?: Request): Promise<Response> {
    if (request !== undefined && request.method !== 'GET') return errorResponse('bad-request', 405)
    try {
      await hub.refreshHosts()
      return jsonResponse(await sessions())
    } catch (error) {
      return errorResponse('storage', 500, error instanceof Error ? error.message : String(error))
    }
  }

  function eventsUnavailable(): Response {
    return jsonResponse({
      ok: false,
      error: { code: ERROR_CODES.eventsUnavailable, message: 'events connection is not open', details: {} },
    })
  }

  async function handleTransportRpc(request: Request): Promise<Response> {
    if (request.method !== 'POST') return errorResponse('bad-request', 405)
    let text: string
    try {
      text = await request.text()
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (text.length > MAX_TRANSPORT_RPC_BYTES) return errorResponse('too-large', 413)
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (!isRecord(input)) return errorResponse('bad-request', 400)
    const hostId = normalizeHostId(input.hostId)
    if (hostId === null) return errorResponse('bad-request', 400)
    if (!isAllowedRpcEndpoint(input.endpoint)) return errorResponse('bad-request', 400)
    if (!isRecord(input.args)) return errorResponse('bad-request', 400)
    let connectionId: string | null = null
    if (input.connectionId !== undefined) {
      connectionId = normalizeConnectionId(input.connectionId)
      if (connectionId === null) return errorResponse('bad-request', 400)
    }
    const endpoint = input.endpoint
    if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT && connectionId === null) return errorResponse('bad-request', 400)
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30000)])
    try {
      const remote = await remoteFor(hostId)
      if (remote === null) {
        if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT) {
          if (hub.hasEventConnection(hostId, connectionId as string)) return errorResponse(ERROR_CODES.notFound, 404)
          return eventsUnavailable()
        }
        return errorResponse(ERROR_CODES.notFound, 404)
      }
      if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT) {
        const value = await remote.eventsResult(connectionId as string, input.args, signal)
        return jsonResponse({ ok: true, value })
      }
      const result: RemoteRpcResult = await remote.call(endpoint, input.args, signal)
      if (result.ok) {
        if (MUTATING_ENDPOINTS.has(endpoint)) clearSessionsCache()
        return jsonResponse({ ok: true, value: result.value })
      }
      return jsonResponse({
        ok: false,
        error: {
          code: result.error.code === '' ? 'remote-error' : result.error.code,
          message: result.error.message,
          details: isRecord(result.error.details) ? result.error.details : {},
        },
      })
    } catch (error) {
      if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT) {
        if (error instanceof HubError && error.code === 'events-unavailable') return eventsUnavailable()
        if (error instanceof HostError && error.remote !== undefined) {
          const remoteError = error.remote
          return jsonResponse({
            ok: false,
            error: {
              code: remoteError.code === '' ? 'remote-error' : remoteError.code,
              message: remoteError.message,
              details: isRecord(remoteError.details) ? remoteError.details : {},
            },
          })
        }
      }
      const failure = error instanceof HubError ? error : toHostError(error)
      return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
    }
  }

  async function handleTransportStream(request: Request): Promise<Response> {
    if (request.method !== 'POST') return errorResponse('bad-request', 405)
    let text: string
    try {
      text = await request.text()
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (text.length > MAX_TRANSPORT_STREAM_BYTES) return errorResponse('too-large', 413)
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (!isRecord(input)) return errorResponse('bad-request', 400)
    const hostId = normalizeHostId(input.hostId)
    if (hostId === null) return errorResponse('bad-request', 400)
    if (!isAllowedStreamEndpoint(input.endpoint)) return errorResponse('bad-request', 400)
    if (!isRecord(input.args)) return errorResponse('bad-request', 400)
    let connectionId: string | null = null
    if (input.connectionId !== undefined) {
      connectionId = normalizeConnectionId(input.connectionId)
      if (connectionId === null) return errorResponse('bad-request', 400)
    }
    if (input.endpoint === REMOTE_EVENT_STREAM_ENDPOINT && connectionId === null) return errorResponse('bad-request', 400)
    let stream: StatusStream
    try {
      const remote = await remoteFor(hostId)
      if (remote === null) return errorResponse('not-found', 404)
      stream = input.endpoint === REMOTE_EVENT_STREAM_ENDPOINT
        ? await remote.openEvents(connectionId as string, request.signal)
        : await remote.openStream(input.endpoint, input.args, request.signal)
    } catch (error) {
      const failure = error instanceof HubError ? error : toHostError(error)
      return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
    }
    if (disposed) {
      try { stream.cancel() } catch { /* already closed */ }
      return errorResponse(ERROR_CODES.notFound, 404)
    }
    const encoder = new TextEncoder()
    const encode = (value: unknown): Uint8Array => encoder.encode(`${JSON.stringify(value)}\n`)
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null
    let pending: Uint8Array[] = []
    let finished = false
    let terminal = false
    let streamHandle: { stop: () => void } | null = null
    let streamConnection: TransportStreamConnection | null = null
    if (connectionId !== null) {
      const key = `${hostId}:${connectionId}`
      const existing = streamConnections.get(key)
      if (existing !== undefined) {
        streamConnections.delete(key)
        try { existing.stream.cancel() } catch { /* already closed */ }
      }
      streamConnection = { hostId, connectionId, stream }
      streamConnections.set(key, streamConnection)
    }
    const flush = (): void => {
      const controller = controllerRef
      if (controller === null) return
      while (pending.length > 0) {
        const desired = controller.desiredSize
        if (desired === null || desired <= 0) return
        const chunk = pending.shift()
        if (chunk === undefined) return
        try {
          controller.enqueue(chunk)
        } catch {
          finish(true)
          return
        }
      }
    }
    function onAbort(): void { finish(true) }
    function finish(close: boolean): void {
      if (finished) return
      finished = true
      request.signal.removeEventListener('abort', onAbort)
      if (streamHandle !== null) openStreams.delete(streamHandle)
      if (streamConnection !== null) {
        const key = `${streamConnection.hostId}:${streamConnection.connectionId}`
        if (streamConnections.get(key) === streamConnection) streamConnections.delete(key)
      }
      try { stream.cancel() } catch { /* already closed */ }
      if (close) {
        const controller = controllerRef
        if (controller !== null) {
          try {
            while (pending.length > 0) {
              const chunk = pending.shift()
              if (chunk !== undefined) controller.enqueue(chunk)
            }
            controller.close()
          } catch { /* stream already closed */ }
        }
      }
      pending = []
    }
    const queue = (value: unknown): void => {
      if (finished) return
      pending.push(encode(value))
      if (pending.length > MAX_TRANSPORT_PENDING_FRAMES) {
        pending = [encode({ type: 'error', error: { code: 'too-large', message: 'stream backlog', details: {} } })]
        terminal = true
        finish(true)
        return
      }
      flush()
    }
    streamHandle = { stop: () => finish(true) }
    openStreams.add(streamHandle)
    if (request.signal.aborted) finish(true)
    else request.signal.addEventListener('abort', onAbort, { once: true })
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller
        if (finished) {
          try { controller.close() } catch { /* already closed */ }
          return
        }
        stream.on('item', (value) => {
          if (value === undefined) return
          queue({ type: 'item', value })
        })
        stream.on('error', (error) => {
          const failure = toHostError(error)
          const remote = failure.remote
          const errorFrame = remote !== undefined
            ? { code: remote.code, message: remote.message, details: isRecord(remote.details) ? remote.details : {} }
            : { code: failure.code, message: failure.detail, details: {} }
          terminal = true
          queue({ type: 'error', error: errorFrame })
          finish(true)
        })
        stream.on('end', () => {
          if (!terminal) {
            terminal = true
            queue({ type: 'end' })
          }
          finish(true)
        })
        stream.on('close', () => {
          if (!terminal) {
            terminal = true
            queue({ type: 'end' })
          }
          finish(true)
        })
      },
      pull() {
        flush()
      },
      cancel() {
        finish(false)
      },
    })
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  }

  async function handleTransportStreamItem(request: Request): Promise<Response> {
    if (request.method !== 'POST') return errorResponse('bad-request', 405)
    let text: string
    try {
      text = await request.text()
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_TRANSPORT_STREAM_ITEM_BYTES) return errorResponse('too-large', 413)
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (!isRecord(input)) return errorResponse('bad-request', 400)
    const hostId = normalizeHostId(input.hostId)
    if (hostId === null) return errorResponse('bad-request', 400)
    const connectionId = normalizeConnectionId(input.connectionId)
    if (connectionId === null) return errorResponse('bad-request', 400)
    if (!Object.prototype.hasOwnProperty.call(input, 'value')) return errorResponse('bad-request', 400)
    const key = `${hostId}:${connectionId}`
    const connection = streamConnections.get(key)
    if (connection === undefined) return errorResponse('not-found', 404)
    if (connection.stream.sendItem === undefined) return errorResponse('not-connected', 409)
    try {
      connection.stream.sendItem(input.value)
    } catch (error) {
      const failure = toHostError(error)
      if (streamConnections.get(key) === connection) streamConnections.delete(key)
      return errorResponse(failure.code, 409, failure.detail)
    }
    return jsonResponse({ ok: true })
  }

  async function handleTransportStreamEnd(request: Request): Promise<Response> {
    if (request.method !== 'POST') return errorResponse('bad-request', 405)
    let text: string
    try {
      text = await request.text()
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (text.length > MAX_TRANSPORT_STREAM_BYTES) return errorResponse('too-large', 413)
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (!isRecord(input)) return errorResponse('bad-request', 400)
    const hostId = normalizeHostId(input.hostId)
    if (hostId === null) return errorResponse('bad-request', 400)
    const connectionId = normalizeConnectionId(input.connectionId)
    if (connectionId === null) return errorResponse('bad-request', 400)
    const key = `${hostId}:${connectionId}`
    const connection = streamConnections.get(key)
    if (connection === undefined) return errorResponse('not-found', 404)
    if (connection.stream.sendEnd === undefined) return errorResponse('not-connected', 409)
    try {
      connection.stream.sendEnd()
    } catch (error) {
      const failure = toHostError(error)
      if (streamConnections.get(key) === connection) streamConnections.delete(key)
      return errorResponse(failure.code, 409, failure.detail)
    }
    return jsonResponse({ ok: true })
  }

  async function handleTransportUpload(request: Request): Promise<Response> {
    if (request.method !== 'POST') return errorResponse('bad-request', 405)
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return errorResponse('bad-request', 400)
    }
    const hostId = normalizeHostId(url.searchParams.get('hostId'))
    if (hostId === null) return errorResponse('bad-request', 400)
    const sessionId = normalizeSessionId(url.searchParams.get('sessionId'))
    if (sessionId === null) return errorResponse('bad-request', 400)
    const nameParam = url.searchParams.get('name')
    const name = nameParam === null ? null : normalizeUploadParam(nameParam, MAX_UPLOAD_NAME_LENGTH)
    if (nameParam !== null && name === null) return errorResponse('bad-request', 400)
    const mediaTypeParam = url.searchParams.get('mediaType')
    const mediaType = mediaTypeParam === null
      ? null
      : normalizeUploadParam(mediaTypeParam, MAX_UPLOAD_MEDIA_TYPE_LENGTH)
    if (mediaTypeParam !== null && mediaType === null) return errorResponse('bad-request', 400)
    try {
      const remote = await remoteFor(hostId)
      if (remote === null) return errorResponse('not-found', 404)
      return await remote.upload(sessionId, { name, mediaType }, request)
    } catch (error) {
      const failure = error instanceof HubError ? error : toHostError(error)
      return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
    }
  }

  let transportScript: string | null = null
  try {
    const script = readFileSync(new URL('./transport.js', import.meta.url), 'utf8')
    if (/<\/script/i.test(script)) {
      ctx.logger?.warn('multi-host-hub-transport: transport script contains </script; skipping injection')
    } else {
      transportScript = script
    }
  } catch (error) {
    ctx.logger?.warn(`multi-host-hub-transport: could not read transport script: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (transportScript !== null) {
    const script = transportScript
    ctx.on('webserver/index-inject', (table, peer) => {
      if (peer?.principal?.kind !== 'owner') return
      if (!Array.isArray(table)) return
      table.push({ kind: 'script', placement: 'head', text: script })
    }, { prepend: true })
  }

  function dispose(): void {
    disposed = true
    unsubscribe()
    for (const handle of [...openStreams]) handle.stop()
    openStreams.clear()
    for (const connection of [...streamConnections.values()]) {
      try { connection.stream.cancel() } catch { /* already closed */ }
    }
    streamConnections.clear()
    sessionsCache = null
    sessionsInFlight = null
  }

  ctx.effect(() => unsubscribe, 'multi-host-hub-transport: sessions cache')
  ctx.effect(() => ctx.connection.fetch.register({
    path: TRANSPORT_SESSIONS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => handleTransportSessions(request),
  }), 'multi-host-hub-transport: sessions route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: TRANSPORT_RPC_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => handleTransportRpc(request),
  }), 'multi-host-hub-transport: rpc route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: TRANSPORT_STREAM_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => handleTransportStream(request),
  }), 'multi-host-hub-transport: stream route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: TRANSPORT_STREAM_ITEM_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => handleTransportStreamItem(request),
  }), 'multi-host-hub-transport: stream item route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: TRANSPORT_STREAM_END_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => handleTransportStreamEnd(request),
  }), 'multi-host-hub-transport: stream end route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: TRANSPORT_UPLOAD_PATH,
    methods: ['POST'],
    requestBody: 'streaming',
    fetch: request => handleTransportUpload(request),
  }), 'multi-host-hub-transport: upload route')
  ctx.effect(() => () => { dispose() }, 'multi-host-hub-transport: streams')
}
