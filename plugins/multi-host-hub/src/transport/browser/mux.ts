import { syntheticEventId } from '../../protocol/ids.js'
import { PROJECT_MERGE_MARKER, ROUTE_PATHS } from '../../protocol/routes.js'
import { WORKSPACE_HOST_COUNT_FIELD, WORKSPACE_MEMBER_IDS_FIELD } from '../../protocol/workspace-merge.js'
import {
  REMOTE_EVENT_STREAM_ENDPOINT,
  REMOTE_EVENT_STREAM_PAYLOAD,
  REMOTE_EVENT_STREAM_READY,
  REMOTE_STREAM_MUX_PATH,
} from '../../protocol/wire.js'
import type {
  RemoteEventAgentId,
  RemoteEventClientId,
  RemoteEventDownlinkFrame,
  RemoteEventEmitFrame,
  RemoteEventId,
  RemoteStreamClientMessage,
  RemoteStreamServerMessage,
} from '../../protocol/wire.js'
import type {
  SessionControlFrame,
  SessionSearchFrame,
  SessionSearchStreamRequest,
} from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionReadFrame } from '@deepseek-ai/dsh-client-ui-session-status/types'
import type {
  EnvironmentView,
  WorkspaceBaseline,
  WorkspaceFollowFrame,
  WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { OfficeDocumentEvent } from '@deepseek-ai/dsh-client-ui-office-frame-forwarding/types'
import type { SessionAutoResumeView } from '@deepseek-ai/dsh-session-auto-resume/types'
import { parseVirtualSessionId } from '../../protocol/ids.js'
import {
  collectVirtualRefs,
  isRecord,
  normalizeRpcError,
  rewriteVirtualToRaw,
  toVirtualId,
  virtualizeProjectionBaseline,
  virtualizeRpcError,
  virtualizeStreamValue,
  virtualizeStructured,
} from './virtual-ids.js'
import type { VirtualRef } from './virtual-ids.js'
import { combineSignalWithTimeout, retryableStreamStatus } from './context.js'
import type { TransportContext, WebSocketConstructor, WorkspaceSourceState } from './context.js'

interface RemoteStreamEntry {
  controller: AbortController
  cancelled: boolean
  closed: boolean
  hostId: string
  connectionId: string
  endpoint: string
}

interface RemoteEventConnection {
  hostId: string
  connectionId: string
  controller: AbortController
  remoteClientId: RemoteEventClientId | null
  pending: RemoteEventDownlinkFrame[]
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

type ComposedEndpoint = 'session/control' | 'sessionStatus/follow' | 'workspace/follow' | 'session/searchStream' | 'officePreview/events' | 'sessionAutoResume/watch' | 'forgePanel/changeRequestStates'

type SearchDoneInfo = Pick<Extract<SessionSearchFrame, { type: 'done' }>, 'hasMore' | 'available' | 'complete' | 'progress'>

interface ComposedHostState {
  hostId: string
  controller: AbortController | null
  connectionId: string | null
  retryTimer: ReturnType<typeof setTimeout> | null
  retryDelayMs: number
  stopped: boolean
  baselineSettled: boolean
  token: number
}

interface ComposedStreamState {
  streamId: string
  endpoint: ComposedEndpoint
  args: Record<string, unknown>
  stopped: boolean
  hostsKnown: boolean
  hosts: Map<string, ComposedHostState>
  refreshTimer: ReturnType<typeof setInterval> | null
  refreshController: AbortController | null
  refreshPending: boolean
  refreshGeneration: number
  baselineTimer: ReturnType<typeof setTimeout> | null
  baselineFlushed: boolean
  baselineFlushRequested: boolean
  localBaselineSettled: boolean
  pending: unknown[]
  localControlBaseline: Record<string, unknown> | null
  localControlExtra: Record<string, unknown>
  hostControlBaselines: Map<string, Record<string, unknown>>
  localStatusItems: unknown[] | null
  hostStatusItems: Map<string, unknown[]>
  localWorkspace: WorkspaceSourceState | null
  hostWorkspace: Map<string, WorkspaceSourceState>
  workspaceSourceOrder: string[]
  localSearchDone: SearchDoneInfo | null
  localSearchEnded: boolean
  remoteSearchDone: Map<string, SearchDoneInfo>
  searchDoneEmitted: boolean
  localAutoResume: SessionAutoResumeView | null
  hostAutoResume: Map<string, SessionAutoResumeView>
  localChangeStates: Map<string, unknown> | null
  hostChangeStates: Map<string, Map<string, unknown>>
}

const MAX_REMOTE_EVENT_PENDING = 1000
const MAX_COMPOSED_PENDING = 1000

function randomConnectionId(): string {
  const globals = globalThis as { crypto?: { randomUUID?: () => string } }
  const uuid = typeof globals.crypto?.randomUUID === 'function'
    ? globals.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `mhh-events-${uuid}`
}

function randomStreamConnectionId(): string {
  const globals = globalThis as { crypto?: { randomUUID?: () => string } }
  const uuid = typeof globals.crypto?.randomUUID === 'function'
    ? globals.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `mhh-stream-${uuid}`
}

export function createMuxSocket(context: TransportContext, WebSocketImpl: WebSocketConstructor, url: string): any {
  const {
    originalFetch,
    hubUrl,
    eventMap,
    eventsRefreshMs,
    eventsRetryMs,
    eventsRetryMaxMs,
    eventsHostsTimeoutMs,
    baselineTimeoutMs,
    releaseOwnerWorkspacePaths,
    replaceOwnerHostWorkspacePaths,
    upsertOwnerHostWorkspacePath,
    removeOwnerHostWorkspacePathById,
    upsertOwnerHostEnvironmentPath,
    removeOwnerHostEnvironmentPath,
    clearOwnerHostWorkspacePaths,
    setLocalWorkspacePathsFromSource,
  } = context
  if (typeof WebSocketImpl !== 'function') throw new TypeError('WebSocket is not available')
  const projectMergeEnabled = (globalThis as Record<string, unknown>)[PROJECT_MERGE_MARKER] === true
  const real = new WebSocketImpl(url)
  const listeners: Record<'open' | 'error' | 'close' | 'message', Array<{ handler: (event: any) => void; once: boolean }>> = {
    open: [],
    error: [],
    close: [],
    message: [],
  }
  const remoteStreams = new Map<string, RemoteStreamEntry>()
  const remoteStreamIds = new Set<string>()
  const uplinkChains = new Map<string, Promise<void>>()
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
      } catch {}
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
      } catch {}
    }
    remoteStreams.clear()
    uplinkChains.clear()
  }

  const remoteEvents = new Map<string, RemoteEventConnection>()
  const remoteEventHosts = new Map<string, RemoteEventHost>()
  let eventsStreamId: string | null = null
  let localEventsReady = false
  let pendingEventFrames: RemoteStreamServerMessage[] = []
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
    } catch {}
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
      } catch {}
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
    } catch {}
  }
  const emitEventValue = (value: RemoteEventDownlinkFrame): void => {
    const streamId = eventsStreamId
    if (streamId === null || socketClosed) return
    const frame: RemoteStreamServerMessage = { type: 'item', streamId, value }
    if (localEventsReady) emitMessage(frame)
    else if (pendingEventFrames.length < MAX_REMOTE_EVENT_PENDING) pendingEventFrames.push(frame)
  }
  const flushEventFrames = (): void => {
    if (!localEventsReady || socketClosed) return
    const frames = pendingEventFrames
    pendingEventFrames = []
    for (const frame of frames) emitMessage(frame)
  }
  const emitSyntheticSessionAdded = (items: unknown[]): boolean => {
    if (socketClosed || eventsStreamId === null) return false
    let emitted = false
    for (const item of items) {
      if (!isRecord(item) || typeof item.sessionId !== 'string' || item.sessionId === '') continue
      emitEventValue({ type: 'emit', event: 'api-session/added', args: [item] })
      emitted = true
    }
    return emitted
  }
  const emitSyntheticSessionStatus = (sessionId: string, running: boolean): boolean => {
    if (socketClosed || eventsStreamId === null || !localEventsReady || sessionId === '') return false
    emitEventValue({ type: 'emit', event: 'api-session/status', args: [sessionId, running] })
    return true
  }
  context.setRemoteSessionEmitter(emitSyntheticSessionAdded)
  context.setRemoteSessionStatusEmitter(emitSyntheticSessionStatus)
  const clearRemoteSessionEmitter = (): void => {
    context.clearRemoteSessionEmitter(emitSyntheticSessionAdded)
    context.clearRemoteSessionStatusEmitter(emitSyntheticSessionStatus)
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
      for (const eventId of cancelled) emitEventValue({ type: 'cancel', eventId: eventId as RemoteEventId })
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
      } catch {}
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
  const emitRemoteSessionEvent = (
    entry: RemoteEventConnection,
    event: RemoteEventEmitFrame['event'],
    args: RemoteEventEmitFrame['args'],
  ): void => {
    if (!event.startsWith('api-session/')) return
    let nextArgs: readonly unknown[]
    if (event === 'api-session/added') {
      const summary = args[0]
      if (!isRecord(summary) || typeof summary.sessionId !== 'string' || summary.sessionId === '') return
      nextArgs = [virtualizeStructured(summary, entry.hostId), ...args.slice(1)]
    } else {
      const first = args[0]
      nextArgs = typeof first === 'string' ? [toVirtualId(entry.hostId, first), ...args.slice(1)] : args
    }
    emitEventValue({ type: 'emit', event, args: nextArgs })
  }
  const processRemoteEventValue = (entry: RemoteEventConnection, value: unknown): void => {
    if (entry.closed || socketClosed) return
    if (!isRecord(value) || typeof value.type !== 'string') return
    const frame = value as RemoteEventDownlinkFrame
    if (frame.type === 'ready') {
      if (entry.remoteClientId !== null) return
      if (typeof frame.clientId !== 'string' || frame.clientId === '') return
      entry.remoteClientId = frame.clientId
      const host = remoteEventHosts.get(entry.hostId)
      if (host !== undefined && host.entry === entry) host.retryDelayMs = eventsRetryMs
      const queued = entry.pending
      entry.pending = []
      for (const queuedValue of queued) processRemoteEventValue(entry, queuedValue)
      return
    }
    if (entry.remoteClientId === null) {
      if (entry.pending.length < MAX_REMOTE_EVENT_PENDING) entry.pending.push(frame)
      return
    }
    if (frame.type === 'emit') {
      if (typeof frame.event !== 'string' || !Array.isArray(frame.args)) return
      emitRemoteSessionEvent(entry, frame.event, frame.args)
      return
    }
    if (frame.type === 'waterfall') {
      if (frame.event !== 'approval/request' && frame.event !== 'user-questions/request') return
      if (typeof frame.eventId !== 'string' || frame.eventId === '') return
      if (typeof frame.agentId !== 'string' || frame.agentId === '') return
      const eventId = syntheticEventId(entry.hostId, frame.eventId)
      const agentId = toVirtualId(entry.hostId, frame.agentId)
      if (agentId === '') return
      eventMap.set(eventId, {
        hostId: entry.hostId,
        connectionId: entry.connectionId,
        remoteClientId: entry.remoteClientId,
        remoteEventId: frame.eventId,
      })
      emitEventValue({
        type: 'waterfall',
        event: frame.event,
        eventId: eventId as RemoteEventId,
        agentId: agentId as RemoteEventAgentId,
        request: virtualizeStructured(frame.request, entry.hostId) as Readonly<Record<string, unknown>>,
      })
      return
    }
    if (frame.type === 'cancel') {
      if (typeof frame.eventId !== 'string' || frame.eventId === '') return
      const eventId = syntheticEventId(entry.hostId, frame.eventId)
      const mapped = eventMap.get(eventId)
      if (mapped === undefined || mapped.connectionId !== entry.connectionId) return
      eventMap.delete(eventId)
      emitEventValue({ type: 'cancel', eventId: eventId as RemoteEventId })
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
        response = await originalFetch(hubUrl(ROUTE_PATHS.transportStream), {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
          body: JSON.stringify({ hostId, endpoint: REMOTE_EVENT_STREAM_ENDPOINT, ...REMOTE_EVENT_STREAM_PAYLOAD, connectionId }),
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
        } catch {}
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
        } catch {}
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
        } catch {}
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
            const response = await originalFetch(hubUrl(ROUTE_PATHS.hosts), init)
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
    const connectionId = randomStreamConnectionId()
    const entry: RemoteStreamEntry = { controller, cancelled: false, closed: false, hostId, connectionId, endpoint }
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
        response = await originalFetch(hubUrl(ROUTE_PATHS.transportStream), {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
          body: JSON.stringify({ hostId, endpoint, args, connectionId }),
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
        } catch {}
        finish()
        return
      }
      if (!response.ok) {
        if (retryableStreamStatus(response.status)) {
          try {
            await response.body?.cancel()
          } catch {}
          if (!inactive()) sendFrame({ type: 'end', streamId })
          finish()
          return
        }
        let data: unknown = null
        try {
          data = await response.json()
        } catch {}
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
          const value = virtualizeStreamValue(frame.value, hostId, endpoint)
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
        } catch {}
      }
      if (terminal || stop) {
        try {
          controller.abort()
        } catch {}
      } else if (!inactive()) {
        sendFrame({ type: 'end', streamId })
      }
      finish()
    })()
  }

  const composedStreams = new Map<string, ComposedStreamState>()
  const isComposedEndpoint = (endpoint: unknown): endpoint is ComposedEndpoint =>
    endpoint === 'session/control'
    || endpoint === 'sessionStatus/follow'
    || endpoint === 'workspace/follow'
    || endpoint === 'session/searchStream'
    || endpoint === 'officePreview/events'
    || endpoint === 'sessionAutoResume/watch'
    || endpoint === 'forgePanel/changeRequestStates'

  const emptyWorkspaceSource = (): WorkspaceSourceState => ({
    items: new Map(),
    itemOrder: [],
    environments: new Map(),
    archived: [],
    pinned: [],
  })
  const workspaceSourceFromBaseline = (value: unknown): WorkspaceSourceState => {
    const source = emptyWorkspaceSource()
    if (!isRecord(value)) return source
    const baseline = value as Partial<WorkspaceBaseline>
    if (Array.isArray(baseline.items)) {
      for (const item of baseline.items) {
        if (!isRecord(item)) continue
        const workspace = item as unknown as WorkspaceView
        if (typeof workspace.workspaceId !== 'string') continue
        source.items.set(workspace.workspaceId, workspace)
        if (!source.itemOrder.includes(workspace.workspaceId)) source.itemOrder.push(workspace.workspaceId)
      }
    }
    if (Array.isArray(baseline.environments)) {
      for (const environment of baseline.environments) {
        if (!isRecord(environment)) continue
        const view = environment as unknown as EnvironmentView
        if (typeof view.environmentId !== 'string') continue
        source.environments.set(view.environmentId, view)
      }
    }
    if (Array.isArray(baseline.archivedSessionIds)) {
      source.archived = baseline.archivedSessionIds.filter(id => typeof id === 'string')
    }
    if (Array.isArray(baseline.pinnedSessionIds)) {
      source.pinned = baseline.pinnedSessionIds.filter(id => typeof id === 'string')
    }
    return source
  }
  const copyWorkspaceSource = (target: WorkspaceSourceState, source: WorkspaceSourceState): void => {
    target.items = source.items
    target.itemOrder = source.itemOrder
    target.environments = source.environments
    target.archived = source.archived
    target.pinned = source.pinned
  }
  const workspaceSourceFor = (stream: ComposedStreamState, key: string): WorkspaceSourceState | null => {
    if (key === 'local') return stream.localWorkspace
    return stream.hostWorkspace.get(key) ?? null
  }
  const ensureHostWorkspaceSource = (stream: ComposedStreamState, hostId: string): WorkspaceSourceState => {
    let source = stream.hostWorkspace.get(hostId)
    if (source === undefined) {
      source = emptyWorkspaceSource()
      stream.hostWorkspace.set(hostId, source)
    }
    if (!stream.workspaceSourceOrder.includes(hostId)) stream.workspaceSourceOrder.push(hostId)
    return source
  }
  const isoTime = (value: unknown): number | null => {
    if (typeof value !== 'string') return null
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  const earlierIso = (left: unknown, right: unknown): string | undefined => {
    const l = isoTime(left)
    const r = isoTime(right)
    if (l === null) return typeof right === 'string' ? right : undefined
    if (r === null) return typeof left === 'string' ? left : undefined
    return r < l ? right as string : left as string
  }
  const laterIso = (left: unknown, right: unknown): string | undefined => {
    const l = isoTime(left)
    const r = isoTime(right)
    if (l === null) return typeof right === 'string' ? right : undefined
    if (r === null) return typeof left === 'string' ? left : undefined
    return r > l ? right as string : left as string
  }
  const mergedWorkspaceGroups = (stream: ComposedStreamState): Array<{ representative: WorkspaceView; members: WorkspaceView[]; sourceKeys: Set<string> }> => {
    const entries: Array<{ sourceKey: string; item: WorkspaceView }> = []
    const pathSourceCounts = new Map<string, Map<string, number>>()
    for (const key of stream.workspaceSourceOrder) {
      const source = workspaceSourceFor(stream, key)
      if (source === null) continue
      for (const id of source.itemOrder) {
        const item = source.items.get(id)
        if (item === undefined) continue
        entries.push({ sourceKey: key, item })
        if (typeof item.path === 'string' && item.path !== '') {
          let counts = pathSourceCounts.get(item.path)
          if (counts === undefined) {
            counts = new Map()
            pathSourceCounts.set(item.path, counts)
          }
          counts.set(key, (counts.get(key) ?? 0) + 1)
        }
      }
    }
    const mergeablePaths = new Set<string>()
    for (const [path, counts] of pathSourceCounts) {
      let mergeable = true
      for (const count of counts.values()) {
        if (count > 1) {
          mergeable = false
          break
        }
      }
      if (mergeable) mergeablePaths.add(path)
    }
    const groups = new Map<string, { representative: WorkspaceView; members: WorkspaceView[]; sourceKeys: Set<string> }>()
    const order: string[] = []
    for (const { sourceKey, item } of entries) {
      const path = typeof item.path === 'string' && item.path !== '' ? item.path : null
      const groupKey = path !== null && mergeablePaths.has(path)
        ? `path:${path}`
        : `item:${sourceKey}:${item.workspaceId}`
      const existing = groups.get(groupKey)
      if (existing === undefined) {
        groups.set(groupKey, { representative: item, members: [item], sourceKeys: new Set([sourceKey]) })
        order.push(groupKey)
      } else {
        existing.sourceKeys.add(sourceKey)
        if (!existing.members.some(member => member.workspaceId === item.workspaceId)) {
          existing.members.push(item)
        }
      }
    }
    return order.map(key => groups.get(key) as { representative: WorkspaceView; members: WorkspaceView[]; sourceKeys: Set<string> })
  }
  const mergeWorkspaceMembers = (representative: WorkspaceView, members: WorkspaceView[], hostCount: number): WorkspaceView => {
    if (members.length <= 1) return representative
    const sessionIds: string[] = []
    for (const member of members) {
      if (!Array.isArray(member.sessionIds)) continue
      for (const id of member.sessionIds) {
        if (typeof id === 'string' && !sessionIds.includes(id)) sessionIds.push(id)
      }
    }
    let createdAt: string | undefined = representative.createdAt
    let updatedAt: string | undefined = representative.updatedAt
    for (const member of members) {
      if (member === representative) continue
      createdAt = earlierIso(createdAt, member.createdAt)
      updatedAt = laterIso(updatedAt, member.updatedAt)
    }
    const memberIds: string[] = []
    for (const member of members) {
      if (typeof member.workspaceId !== 'string' || member.workspaceId === '') continue
      if (!memberIds.includes(member.workspaceId)) memberIds.push(member.workspaceId)
    }
    const merged: Record<string, unknown> = { ...representative, sessionIds }
    if (hostCount > 1) merged[WORKSPACE_HOST_COUNT_FIELD] = hostCount
    if (memberIds.length > 1) merged[WORKSPACE_MEMBER_IDS_FIELD] = memberIds
    if (createdAt !== undefined) merged.createdAt = createdAt
    if (updatedAt !== undefined) merged.updatedAt = updatedAt
    return merged as unknown as WorkspaceView
  }
  const mergedWorkspaceBaselineValue = (stream: ComposedStreamState): Record<string, unknown> => {
    const items: unknown[] = []
    const environments: unknown[] = []
    const archived: string[] = []
    const pinned: string[] = []
    const seenEnvironments = new Set<string>()
    if (projectMergeEnabled) {
      for (const group of mergedWorkspaceGroups(stream)) {
        items.push(mergeWorkspaceMembers(group.representative, group.members, group.sourceKeys.size))
      }
    } else {
      const seenItems = new Set<string>()
      for (const key of stream.workspaceSourceOrder) {
        const source = workspaceSourceFor(stream, key)
        if (source === null) continue
        for (const id of source.itemOrder) {
          const item = source.items.get(id)
          if (item === undefined || seenItems.has(id)) continue
          seenItems.add(id)
          items.push(item)
        }
      }
    }
    for (const key of stream.workspaceSourceOrder) {
      const source = workspaceSourceFor(stream, key)
      if (source === null) continue
      for (const [id, environment] of source.environments) {
        if (seenEnvironments.has(id)) continue
        seenEnvironments.add(id)
        environments.push(environment)
      }
      for (const id of source.archived) if (!archived.includes(id)) archived.push(id)
      for (const id of source.pinned) if (!pinned.includes(id)) pinned.push(id)
    }
    return { items, environments, archivedSessionIds: archived, pinnedSessionIds: pinned }
  }
  const mergedWorkspaceOrder = (stream: ComposedStreamState): string[] => {
    const order: string[] = []
    if (projectMergeEnabled) {
      const representativeByMember = new Map<string, string>()
      for (const group of mergedWorkspaceGroups(stream)) {
        for (const member of group.members) representativeByMember.set(member.workspaceId, group.representative.workspaceId)
      }
      for (const key of stream.workspaceSourceOrder) {
        const source = workspaceSourceFor(stream, key)
        if (source === null) continue
        for (const id of source.itemOrder) {
          const representative = representativeByMember.get(id) ?? id
          if (!order.includes(representative)) order.push(representative)
        }
      }
      return order
    }
    for (const key of stream.workspaceSourceOrder) {
      const source = workspaceSourceFor(stream, key)
      if (source === null) continue
      for (const id of source.itemOrder) if (!order.includes(id)) order.push(id)
    }
    return order
  }
  const mergedArchived = (stream: ComposedStreamState): string[] => {
    const archived: string[] = []
    for (const key of stream.workspaceSourceOrder) {
      const source = workspaceSourceFor(stream, key)
      if (source === null) continue
      for (const id of source.archived) if (!archived.includes(id)) archived.push(id)
    }
    return archived
  }
  const mergedPinned = (stream: ComposedStreamState): string[] => {
    const pinned: string[] = []
    for (const key of stream.workspaceSourceOrder) {
      const source = workspaceSourceFor(stream, key)
      if (source === null) continue
      for (const id of source.pinned) if (!pinned.includes(id)) pinned.push(id)
    }
    return pinned
  }
  const composedAutoResumeView = (stream: ComposedStreamState): SessionAutoResumeView => {
    const local = stream.localAutoResume
    const remote = [...stream.hostAutoResume.values()]
    const items: SessionAutoResumeView['items'] = []
    const earlierRuns: SessionAutoResumeView['earlierRuns'] = []
    if (local !== null) {
      if (Array.isArray(local.items)) items.push(...local.items)
      if (Array.isArray(local.earlierRuns)) earlierRuns.push(...local.earlierRuns)
    }
    for (const view of remote) {
      if (Array.isArray(view.items)) items.push(...view.items)
      if (Array.isArray(view.earlierRuns)) earlierRuns.push(...view.earlierRuns)
    }
    const meta = local ?? remote[0] ?? null
    earlierRuns.sort((left, right) => {
      const l = isRecord(left) && typeof left.startedAt === 'number' && Number.isFinite(left.startedAt)
        ? left.startedAt
        : Number.POSITIVE_INFINITY
      const r = isRecord(right) && typeof right.startedAt === 'number' && Number.isFinite(right.startedAt)
        ? right.startedAt
        : Number.POSITIVE_INFINITY
      return l - r
    })
    return { ...(meta ?? {}), items, earlierRuns } as SessionAutoResumeView
  }
  const applyWorkspaceIncrement = (source: WorkspaceSourceState, frame: WorkspaceFollowFrame): void => {
    if (frame.type === 'replace') {
      copyWorkspaceSource(source, workspaceSourceFromBaseline(frame.value))
      return
    }
    if (frame.type === 'upsert' && isRecord(frame.workspace) && typeof frame.workspace.workspaceId === 'string') {
      const workspace = frame.workspace
      const id = workspace.workspaceId
      if (!source.items.has(id)) source.itemOrder.unshift(id)
      source.items.set(id, workspace)
      return
    }
    if (frame.type === 'remove' && typeof frame.workspaceId === 'string') {
      source.items.delete(frame.workspaceId)
      source.itemOrder = source.itemOrder.filter(id => id !== frame.workspaceId)
      return
    }
    if (frame.type === 'order' && Array.isArray(frame.workspaceIds)) {
      const ids = frame.workspaceIds.filter(id => typeof id === 'string')
      const order: string[] = [...ids]
      for (const id of source.items.keys()) if (!order.includes(id)) order.push(id)
      source.itemOrder = order
      return
    }
    if (frame.type === 'archived' && Array.isArray(frame.archivedSessionIds)) {
      source.archived = frame.archivedSessionIds.filter(id => typeof id === 'string')
      return
    }
    if (frame.type === 'pinned' && Array.isArray(frame.pinnedSessionIds)) {
      source.pinned = frame.pinnedSessionIds.filter(id => typeof id === 'string')
      return
    }
    if (frame.type === 'environment' && isRecord(frame.environment) && typeof frame.environment.environmentId === 'string') {
      source.environments.set(frame.environment.environmentId, frame.environment)
      return
    }
    if (frame.type === 'environmentRemoved' && typeof frame.environmentId === 'string') {
      source.environments.delete(frame.environmentId)
    }
  }

  const clearComposedBaselineTimer = (stream: ComposedStreamState): void => {
    if (stream.baselineTimer === null) return
    clearTimeout(stream.baselineTimer)
    stream.baselineTimer = null
  }
  const emitComposedItem = (stream: ComposedStreamState, value: unknown): void => {
    if (stream.stopped || socketClosed) return
    emitMessage({ type: 'item', streamId: stream.streamId, value })
  }
  const emitComposedEnd = (stream: ComposedStreamState): void => {
    if (stream.stopped || socketClosed) return
    emitMessage({ type: 'end', streamId: stream.streamId })
  }
  const MERGED_WORKSPACE_REPLACE = Symbol('merged-workspace-replace')
  const resolveComposedValue = (stream: ComposedStreamState, value: unknown): unknown => {
    if (value === MERGED_WORKSPACE_REPLACE) {
      return { type: 'replace', value: mergedWorkspaceBaselineValue(stream) }
    }
    return value
  }
  const queueComposedValue = (stream: ComposedStreamState, value: unknown): void => {
    if (stream.stopped) return
    if (stream.baselineFlushed) emitComposedItem(stream, resolveComposedValue(stream, value))
    else if (stream.pending.length < MAX_COMPOSED_PENDING) stream.pending.push(value)
  }
  const emitWorkspaceReplace = (stream: ComposedStreamState): void => {
    emitComposedItem(stream, { type: 'replace', value: mergedWorkspaceBaselineValue(stream) })
  }
  const emitControlBaselineProjections = (stream: ComposedStreamState, projections: Record<string, unknown>): void => {
    for (const [sessionId, rawBaseline] of Object.entries(projections)) {
      if (!isRecord(rawBaseline)) continue
      const values = isRecord(rawBaseline.values) ? rawBaseline.values : {}
      const changes = Object.entries(values).map(([key, val]) => ({ key, val }))
      emitComposedItem(stream, {
        type: 'projection',
        sessionId,
        seq: typeof rawBaseline.asOfSeq === 'number' ? rawBaseline.asOfSeq : 0,
        changes,
      })
    }
  }
  const foldChangeStates = (target: Map<string, unknown>, states: unknown[]): void => {
    for (const state of states) {
      if (isRecord(state) && typeof state.url === 'string') target.set(state.url, state)
    }
  }
  const composedChangeStatesFrame = (stream: ComposedStreamState): Record<string, unknown> | null => {
    if (stream.localChangeStates === null && stream.hostChangeStates.size === 0) return null
    const states: unknown[] = []
    if (stream.localChangeStates !== null) states.push(...stream.localChangeStates.values())
    for (const hostStates of stream.hostChangeStates.values()) states.push(...hostStates.values())
    return { type: 'baseline', states }
  }
  const composedBaselineFrame = (stream: ComposedStreamState): unknown | null => {
    if (stream.endpoint === 'session/control') {
      if (stream.localControlBaseline === null && stream.hostControlBaselines.size === 0) return null
      const projections: Record<string, unknown> = {}
      if (stream.localControlBaseline !== null && isRecord(stream.localControlBaseline.projections)) {
        Object.assign(projections, stream.localControlBaseline.projections)
      }
      for (const baseline of stream.hostControlBaselines.values()) {
        if (isRecord(baseline.projections)) Object.assign(projections, baseline.projections)
      }
      return { type: 'baseline', value: { ...stream.localControlExtra, projections } }
    }
    if (stream.endpoint === 'sessionStatus/follow') {
      if (stream.localStatusItems === null && stream.hostStatusItems.size === 0) return null
      const items: unknown[] = []
      if (stream.localStatusItems !== null) items.push(...stream.localStatusItems)
      for (const hostItems of stream.hostStatusItems.values()) items.push(...hostItems)
      return { type: 'baseline', items }
    }
    if (stream.endpoint === 'officePreview/events' || stream.endpoint === 'session/searchStream' || stream.endpoint === 'sessionAutoResume/watch') return null
    if (stream.endpoint === 'forgePanel/changeRequestStates') return composedChangeStatesFrame(stream)
    if (stream.localWorkspace === null && stream.hostWorkspace.size === 0) return null
    return { type: 'baseline', value: mergedWorkspaceBaselineValue(stream) }
  }
  const flushComposedBaseline = (stream: ComposedStreamState): void => {
    if (stream.stopped || stream.baselineFlushed) return
    const frame = composedBaselineFrame(stream)
    if (frame === null) return
    stream.baselineFlushed = true
    clearComposedBaselineTimer(stream)
    emitComposedItem(stream, frame)
    const pending = stream.pending
    stream.pending = []
    for (const value of pending) emitComposedItem(stream, resolveComposedValue(stream, value))
  }
  const maybeFlushComposedBaseline = (stream: ComposedStreamState): void => {
    if (stream.stopped || stream.baselineFlushed) return
    if (!stream.baselineFlushRequested) {
      if (!stream.hostsKnown || !stream.localBaselineSettled) return
      for (const host of stream.hosts.values()) {
        if (!host.baselineSettled) return
      }
    }
    flushComposedBaseline(stream)
  }

  const stopComposedHostConnection = (host: ComposedHostState): void => {
    host.token += 1
    if (host.retryTimer !== null) {
      clearTimeout(host.retryTimer)
      host.retryTimer = null
    }
    const controller = host.controller
    host.controller = null
    host.connectionId = null
    if (controller === null) return
    try {
      controller.abort()
    } catch {}
  }
  const removeComposedHost = (stream: ComposedStreamState, hostId: string): void => {
    const host = stream.hosts.get(hostId)
    if (host !== undefined) {
      host.stopped = true
      stopComposedHostConnection(host)
      stream.hosts.delete(hostId)
    }
    if (stream.endpoint === 'session/control') {
      stream.hostControlBaselines.delete(hostId)
      return
    }
    if (stream.endpoint === 'sessionStatus/follow') {
      stream.hostStatusItems.delete(hostId)
      return
    }
    if (stream.endpoint === 'session/searchStream') {
      stream.remoteSearchDone.delete(hostId)
      return
    }
    if (stream.endpoint === 'sessionAutoResume/watch') {
      stream.hostAutoResume.delete(hostId)
      if (stream.baselineFlushed) emitComposedItem(stream, composedAutoResumeView(stream))
      return
    }
    if (stream.endpoint === 'officePreview/events') return
    if (stream.endpoint === 'forgePanel/changeRequestStates') {
      stream.hostChangeStates.delete(hostId)
      if (stream.baselineFlushed) {
        const frame = composedChangeStatesFrame(stream)
        if (frame !== null) emitComposedItem(stream, frame)
      }
      return
    }
    const source = stream.hostWorkspace.get(hostId)
    stream.hostWorkspace.delete(hostId)
    stream.workspaceSourceOrder = stream.workspaceSourceOrder.filter(key => key !== hostId)
    clearOwnerHostWorkspacePaths(stream, hostId)
    if (source === undefined || !stream.baselineFlushed) return
    emitWorkspaceReplace(stream)
  }

  const convertControlBaseline = (value: unknown, hostId: string): Record<string, unknown> | null => {
    if (!isRecord(value) || value.type !== 'baseline' || !isRecord(value.value)) return null
    const rawProjections = isRecord(value.value.projections) ? value.value.projections : {}
    const projections: Record<string, unknown> = {}
    for (const [sessionId, baseline] of Object.entries(rawProjections)) {
      projections[toVirtualId(hostId, sessionId)] = virtualizeProjectionBaseline(baseline, hostId)
    }
    return { ...value.value, projections }
  }
  const convertControlProjection = (value: unknown, hostId: string): Record<string, unknown> | null => {
    if (!isRecord(value) || value.type !== 'projection') return null
    const sessionId = typeof value.sessionId === 'string' ? toVirtualId(hostId, value.sessionId) : value.sessionId
    const changes = Array.isArray(value.changes)
      ? value.changes.map((change) => {
        if (!isRecord(change)) return change
        if (change.key === 'subagentCatalog' && Array.isArray(change.val)) {
          return {
            ...change,
            val: change.val.map((entry: unknown) => {
              if (!isRecord(entry) || typeof entry.id !== 'string') return entry
              return { ...entry, id: toVirtualId(hostId, entry.id) }
            }),
          }
        }
        return change
      })
      : value.changes
    return { ...value, sessionId, changes }
  }
  const convertStatusBaseline = (value: unknown, hostId: string): unknown[] | null => {
    if (!isRecord(value) || value.type !== 'baseline' || !Array.isArray(value.items)) return null
    return value.items.map(item => virtualizeStructured(item, hostId))
  }
  const convertStatusChanged = (value: unknown, hostId: string): Record<string, unknown> | null => {
    if (!isRecord(value) || value.type !== 'changed') return null
    return { ...value, state: virtualizeStructured(value.state, hostId) }
  }
  const convertWorkspaceBaseline = (value: unknown, hostId: string): Record<string, unknown> | null => {
    if (!isRecord(value) || value.type !== 'baseline' || !isRecord(value.value)) return null
    return virtualizeStructured(value.value, hostId) as Record<string, unknown>
  }
  const localWorkspaceIncrementFrame = (
    stream: ComposedStreamState,
    frame: WorkspaceFollowFrame,
  ): unknown => {
    if (frame.type === 'replace') {
      return projectMergeEnabled
        ? MERGED_WORKSPACE_REPLACE
        : { type: 'replace', value: mergedWorkspaceBaselineValue(stream) }
    }
    if (projectMergeEnabled && (frame.type === 'upsert' || frame.type === 'remove')) {
      return MERGED_WORKSPACE_REPLACE
    }
    if (frame.type === 'order') return { type: 'order', workspaceIds: mergedWorkspaceOrder(stream) }
    if (frame.type === 'archived') return { type: 'archived', archivedSessionIds: mergedArchived(stream) }
    if (frame.type === 'pinned') return { type: 'pinned', pinnedSessionIds: mergedPinned(stream) }
    return frame
  }
  const remoteWorkspaceIncrementFrame = (
    stream: ComposedStreamState,
    hostId: string,
    converted: Record<string, any>,
  ): unknown => {
    const source = ensureHostWorkspaceSource(stream, hostId)
    applyWorkspaceIncrement(source, converted as unknown as WorkspaceFollowFrame)
    if (converted.type === 'replace') {
      const value = isRecord(converted.value) ? converted.value : {}
      replaceOwnerHostWorkspacePaths(
        stream,
        hostId,
        Array.isArray(value.items) ? value.items : [],
        Array.isArray(value.environments) ? value.environments : [],
      )
      return projectMergeEnabled
        ? MERGED_WORKSPACE_REPLACE
        : { type: 'replace', value: mergedWorkspaceBaselineValue(stream) }
    }
    if (converted.type === 'upsert') {
      upsertOwnerHostWorkspacePath(stream, hostId, converted.workspace)
      if (projectMergeEnabled) return MERGED_WORKSPACE_REPLACE
      return { type: 'upsert', workspace: converted.workspace }
    }
    if (converted.type === 'remove') {
      removeOwnerHostWorkspacePathById(stream, hostId, converted.workspaceId)
      if (projectMergeEnabled) return MERGED_WORKSPACE_REPLACE
      return { type: 'remove', workspaceId: converted.workspaceId }
    }
    if (converted.type === 'order') {
      return { type: 'order', workspaceIds: mergedWorkspaceOrder(stream) }
    }
    if (converted.type === 'archived') {
      return { type: 'archived', archivedSessionIds: mergedArchived(stream) }
    }
    if (converted.type === 'pinned') {
      return { type: 'pinned', pinnedSessionIds: mergedPinned(stream) }
    }
    if (converted.type === 'environment') {
      upsertOwnerHostEnvironmentPath(stream, hostId, converted.environment)
      return { type: 'environment', environment: converted.environment }
    }
    if (converted.type === 'environmentRemoved') {
      removeOwnerHostEnvironmentPath(stream, hostId, converted.environmentId)
      return { type: 'environmentRemoved', environmentId: converted.environmentId }
    }
    return converted
  }

  const buildSearchArgs = (args: Record<string, unknown>, hostId: string): Record<string, unknown> => {
    const request = isRecord(args.request)
      ? args.request as SessionSearchStreamRequest & Record<string, unknown>
      : null
    if (request === null || !Array.isArray(request.seen)) return args
    const seen: string[] = []
    for (const id of request.seen) {
      if (typeof id !== 'string') continue
      const parsed = parseVirtualSessionId(id)
      if (parsed === null || parsed.hostId !== hostId) continue
      seen.push(parsed.sessionId)
    }
    return { ...args, request: { ...request, seen } }
  }
  const searchDoneInfo = (value: unknown): SearchDoneInfo => {
    if (!isRecord(value)) return { hasMore: false, available: false, complete: false }
    const info: SearchDoneInfo = {
      hasMore: value.hasMore === true,
      available: value.available === true,
      complete: value.complete !== false,
      ...(value.progress !== undefined ? { progress: value.progress } : {}),
    }
    return info
  }
  const maybeFinishSearch = (stream: ComposedStreamState): void => {
    if (stream.stopped || stream.searchDoneEmitted || !stream.hostsKnown) return
    if (stream.localSearchDone === null && !stream.localSearchEnded) return
    for (const hostId of stream.hosts.keys()) {
      if (!stream.remoteSearchDone.has(hostId)) return
    }
    const sources: Array<{ info: SearchDoneInfo; local: boolean }> = []
    if (stream.localSearchDone !== null) sources.push({ info: stream.localSearchDone, local: true })
    else if (stream.localSearchEnded) sources.push({ info: { hasMore: false, available: true, complete: true }, local: true })
    for (const done of stream.remoteSearchDone.values()) sources.push({ info: done, local: false })
    const hasMore = sources.some(source => source.info.hasMore)
    const available = sources.some(source => source.info.available)
    const complete = sources.every(source => !source.info.available || source.info.complete)
    const localProgress = sources.find(source => source.local && source.info.available && source.info.progress !== undefined)
    const anyProgress = sources.find(source => source.info.available && source.info.progress !== undefined)
    const progress = localProgress?.info.progress ?? anyProgress?.info.progress
    stream.searchDoneEmitted = true
    const done: Record<string, unknown> = { type: 'done', hasMore, available, complete }
    if (progress !== undefined) done.progress = progress
    emitComposedItem(stream, done)
    emitComposedEnd(stream)
    for (const host of stream.hosts.values()) stopComposedHostConnection(host)
    if (stream.localSearchEnded) composedStreams.delete(stream.streamId)
  }

  const processRemoteComposedValue = (stream: ComposedStreamState, host: ComposedHostState, value: unknown): void => {
    if (stream.stopped || socketClosed || host.stopped) return
    if (stream.endpoint === 'session/searchStream' && stream.searchDoneEmitted) return
    const hostId = host.hostId
    if (stream.endpoint === 'session/control') {
      if (!isRecord(value)) return
      const frame = value as SessionControlFrame
      if (frame.type === 'baseline') {
        const converted = convertControlBaseline(frame, hostId)
        if (converted === null) return
        stream.hostControlBaselines.set(hostId, converted)
        host.baselineSettled = true
        host.retryDelayMs = eventsRetryMs
        if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream)
        else if (isRecord(converted.projections)) emitControlBaselineProjections(stream, converted.projections)
        return
      }
      if (frame.type === 'projection') {
        const converted = convertControlProjection(frame, hostId)
        if (converted !== null) queueComposedValue(stream, converted)
      }
      return
    }
    if (stream.endpoint === 'sessionStatus/follow') {
      if (!isRecord(value)) return
      const frame = value as SessionReadFrame
      if (frame.type === 'baseline') {
        const items = convertStatusBaseline(frame, hostId)
        if (items === null) return
        stream.hostStatusItems.set(hostId, items)
        host.baselineSettled = true
        host.retryDelayMs = eventsRetryMs
        if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream)
        else {
          for (const item of items) emitComposedItem(stream, { type: 'changed', state: item })
        }
        return
      }
      if (frame.type === 'changed') {
        const converted = convertStatusChanged(frame, hostId)
        if (converted !== null) queueComposedValue(stream, converted)
      }
      return
    }
    if (stream.endpoint === 'workspace/follow') {
      if (!isRecord(value)) return
      const frame = value as WorkspaceFollowFrame
      if (frame.type === 'baseline') {
        const converted = convertWorkspaceBaseline(frame, hostId)
        if (converted === null) return
        const source = workspaceSourceFromBaseline(converted)
        stream.hostWorkspace.set(hostId, source)
        if (!stream.workspaceSourceOrder.includes(hostId)) stream.workspaceSourceOrder.push(hostId)
        replaceOwnerHostWorkspacePaths(
          stream,
          hostId,
          Array.isArray(converted.items) ? converted.items : [],
          Array.isArray(converted.environments) ? converted.environments : [],
        )
        host.baselineSettled = true
        host.retryDelayMs = eventsRetryMs
        if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream)
        else emitWorkspaceReplace(stream)
        return
      }
      const converted = virtualizeStructured(frame, hostId)
      if (!isRecord(converted)) return
      const increment = remoteWorkspaceIncrementFrame(stream, hostId, converted)
      queueComposedValue(stream, increment)
      return
    }
    if (stream.endpoint === 'officePreview/events') {
      if (!isRecord(value)) return
      const frame = value as OfficeDocumentEvent
      emitComposedItem(stream, virtualizeStructured(frame, hostId))
      return
    }
    if (stream.endpoint === 'sessionAutoResume/watch') {
      if (!isRecord(value)) return
      const view = value as SessionAutoResumeView
      stream.hostAutoResume.set(hostId, virtualizeStructured(view, hostId) as SessionAutoResumeView)
      host.baselineSettled = true
      host.retryDelayMs = eventsRetryMs
      if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream)
      else emitComposedItem(stream, composedAutoResumeView(stream))
      return
    }
    if (stream.endpoint === 'forgePanel/changeRequestStates') {
      if (!isRecord(value)) return
      if ((value.type !== 'baseline' && value.type !== 'changed') || !Array.isArray(value.states)) return
      const states = value.states
      if (value.type === 'baseline') {
        const map = new Map<string, unknown>()
        foldChangeStates(map, states)
        stream.hostChangeStates.set(hostId, map)
        host.baselineSettled = true
        host.retryDelayMs = eventsRetryMs
        if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream)
        else {
          const frame = composedChangeStatesFrame(stream)
          if (frame !== null) emitComposedItem(stream, frame)
        }
        return
      }
      let map = stream.hostChangeStates.get(hostId)
      if (map === undefined) {
        map = new Map()
        stream.hostChangeStates.set(hostId, map)
      }
      foldChangeStates(map, states)
      queueComposedValue(stream, { type: 'changed', states })
      return
    }
    if (!isRecord(value)) return
    const frame = value as SessionSearchFrame
    if (stream.remoteSearchDone.has(hostId)) return
    if (frame.type === 'matches') {
      const items = Array.isArray(frame.items)
        ? frame.items.map(item => virtualizeStructured(item, hostId))
        : []
      emitComposedItem(stream, { type: 'matches', items })
      return
    }
    if (frame.type === 'done') {
      stream.remoteSearchDone.set(hostId, searchDoneInfo(frame))
      maybeFinishSearch(stream)
    }
  }

  const processLocalComposedValue = (stream: ComposedStreamState, value: unknown): void => {
    if (stream.stopped || socketClosed) return
    if (stream.endpoint === 'session/searchStream' && (stream.searchDoneEmitted || stream.localSearchDone !== null)) return
    if (stream.endpoint === 'session/control') {
      if (!isRecord(value)) return
      const frame = value as SessionControlFrame
      if (frame.type === 'baseline') {
        const controlValue: Record<string, unknown> = isRecord(frame.value)
          ? frame.value as unknown as Record<string, unknown>
          : {}
        if (stream.baselineFlushed) {
          const projections = isRecord(controlValue.projections) ? controlValue.projections : {}
          emitControlBaselineProjections(stream, projections)
          return
        }
        const baselineValue = controlValue
        const projections = isRecord(baselineValue.projections) ? baselineValue.projections : {}
        const extra: Record<string, unknown> = {}
        for (const [key, entry] of Object.entries(baselineValue)) {
          if (key !== 'projections') extra[key] = entry
        }
        stream.localControlExtra = extra
        stream.localControlBaseline = { projections }
        stream.localBaselineSettled = true
        maybeFlushComposedBaseline(stream)
        return
      }
      queueComposedValue(stream, frame)
      return
    }
    if (stream.endpoint === 'sessionStatus/follow') {
      if (!isRecord(value)) return
      const frame = value as SessionReadFrame
      if (frame.type === 'baseline') {
        const items = Array.isArray(frame.items) ? frame.items : []
        if (stream.baselineFlushed) {
          for (const item of items) emitComposedItem(stream, { type: 'changed', state: item })
          return
        }
        stream.localStatusItems = items
        stream.localBaselineSettled = true
        maybeFlushComposedBaseline(stream)
        return
      }
      queueComposedValue(stream, frame)
      return
    }
    if (stream.endpoint === 'workspace/follow') {
      if (!isRecord(value)) return
      const frame = value as WorkspaceFollowFrame
      if (frame.type === 'baseline') {
        const source = workspaceSourceFromBaseline(frame.value)
        stream.localWorkspace = source
        setLocalWorkspacePathsFromSource(stream, source)
        if (!stream.workspaceSourceOrder.includes('local')) stream.workspaceSourceOrder.unshift('local')
        if (stream.baselineFlushed) {
          emitWorkspaceReplace(stream)
          return
        }
        stream.localBaselineSettled = true
        maybeFlushComposedBaseline(stream)
        return
      }
      if (stream.localWorkspace !== null) {
        applyWorkspaceIncrement(stream.localWorkspace, frame)
        setLocalWorkspacePathsFromSource(stream, stream.localWorkspace)
        queueComposedValue(stream, localWorkspaceIncrementFrame(stream, frame))
        return
      }
      queueComposedValue(stream, frame)
      return
    }
    if (stream.endpoint === 'officePreview/events') {
      const frame = value as OfficeDocumentEvent
      emitComposedItem(stream, frame)
      return
    }
    if (stream.endpoint === 'sessionAutoResume/watch') {
      if (!isRecord(value)) return
      const view = value as SessionAutoResumeView
      stream.localAutoResume = view
      if (!stream.baselineFlushed) {
        stream.localBaselineSettled = true
        maybeFlushComposedBaseline(stream)
      } else {
        emitComposedItem(stream, composedAutoResumeView(stream))
      }
      return
    }
    if (stream.endpoint === 'forgePanel/changeRequestStates') {
      if (!isRecord(value)) return
      if ((value.type !== 'baseline' && value.type !== 'changed') || !Array.isArray(value.states)) return
      const states = value.states
      if (value.type === 'baseline') {
        const map = new Map<string, unknown>()
        foldChangeStates(map, states)
        stream.localChangeStates = map
        if (stream.baselineFlushed) {
          const frame = composedChangeStatesFrame(stream)
          if (frame !== null) emitComposedItem(stream, frame)
          return
        }
        stream.localBaselineSettled = true
        maybeFlushComposedBaseline(stream)
        return
      }
      let map = stream.localChangeStates
      if (map === null) {
        map = new Map()
        stream.localChangeStates = map
      }
      foldChangeStates(map, states)
      queueComposedValue(stream, { type: 'changed', states })
      return
    }
    if (!isRecord(value)) return
    const frame = value as SessionSearchFrame
    if (frame.type === 'matches') {
      emitComposedItem(stream, frame)
      return
    }
    if (frame.type === 'done') {
      stream.localSearchDone = searchDoneInfo(frame)
      maybeFinishSearch(stream)
    }
  }

  const stopComposedStream = (stream: ComposedStreamState): void => {
    if (stream.stopped) return
    stream.stopped = true
    clearComposedBaselineTimer(stream)
    if (stream.refreshTimer !== null) {
      clearInterval(stream.refreshTimer)
      stream.refreshTimer = null
    }
    stream.refreshGeneration += 1
    const refreshController = stream.refreshController
    stream.refreshController = null
    if (refreshController !== null) {
      try {
        refreshController.abort()
      } catch {}
    }
    for (const host of stream.hosts.values()) {
      host.stopped = true
      stopComposedHostConnection(host)
    }
    stream.hosts.clear()
    stream.pending = []
    releaseOwnerWorkspacePaths(stream)
    composedStreams.delete(stream.streamId)
    uplinkChains.delete(stream.streamId)
  }

  const scheduleComposedHostReconnect = (stream: ComposedStreamState, host: ComposedHostState): void => {
    if (host.stopped || stream.stopped || socketClosed) return
    if (stream.endpoint === 'session/searchStream') return
    if (host.retryTimer !== null) return
    const delay = host.retryDelayMs
    host.retryDelayMs = Math.min(eventsRetryMaxMs, host.retryDelayMs * 2)
    host.retryTimer = setTimeout(() => {
      host.retryTimer = null
      if (host.stopped || stream.stopped || socketClosed) return
      if (stream.hosts.get(host.hostId) !== host) return
      connectComposedHost(stream, host)
    }, delay)
  }

  const finishComposedHostConnection = (
    stream: ComposedStreamState,
    host: ComposedHostState,
    reconnect: boolean,
  ): void => {
    if (host.stopped || stream.stopped || socketClosed) return
    host.baselineSettled = true
    if (stream.endpoint === 'session/searchStream') {
      if (!stream.remoteSearchDone.has(host.hostId)) {
        stream.remoteSearchDone.set(host.hostId, { hasMore: false, available: false, complete: true })
      }
      maybeFinishSearch(stream)
      return
    }
    maybeFlushComposedBaseline(stream)
    if (reconnect) scheduleComposedHostReconnect(stream, host)
  }

  const connectComposedHost = (stream: ComposedStreamState, host: ComposedHostState): void => {
    if (host.stopped || stream.stopped || socketClosed) return
    const previous = host.controller
    if (previous !== null) {
      try {
        previous.abort()
      } catch {}
    }
    const token = ++host.token
    const controller = new AbortController()
    const connectionId = randomStreamConnectionId()
    host.controller = controller
    host.connectionId = connectionId
    const hostId = host.hostId
    const args = stream.endpoint === 'session/searchStream' ? buildSearchArgs(stream.args, hostId) : stream.args
    const inactive = (): boolean => host.stopped || stream.stopped || socketClosed || host.token !== token || host.controller !== controller
    void (async () => {
      let response: Response
      try {
        response = await originalFetch(hubUrl(ROUTE_PATHS.transportStream), {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
          body: JSON.stringify({ hostId, endpoint: stream.endpoint, args, connectionId }),
          signal: controller.signal,
        })
      } catch {
        if (!inactive()) {
          if (host.controller === controller) {
            host.controller = null
            if (host.connectionId === connectionId) host.connectionId = null
          }
          finishComposedHostConnection(stream, host, true)
        }
        return
      }
      if (inactive()) {
        try {
          await response.body?.cancel()
        } catch {}
        return
      }
      if (!response.ok || response.body === null) {
        try {
          await response.body?.cancel()
        } catch {}
        const stillActive = !(host.stopped || stream.stopped || socketClosed || host.token !== token)
        if (host.controller === controller) {
          host.controller = null
          if (host.connectionId === connectionId) host.connectionId = null
        }
        if (stillActive) finishComposedHostConnection(stream, host, true)
        return
      }
      host.retryDelayMs = eventsRetryMs
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let stop = false
      let settled = false
      const settle = (reconnect: boolean): void => {
        if (settled) return
        settled = true
        const stillActive = !(host.stopped || stream.stopped || socketClosed || host.token !== token)
        if (host.controller === controller) {
          host.controller = null
          if (host.connectionId === connectionId) host.connectionId = null
        }
        if (stillActive) finishComposedHostConnection(stream, host, reconnect)
      }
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
          processRemoteComposedValue(stream, host, frame.value)
        } else if (frame.type === 'error') {
          stop = true
          settle(true)
        } else if (frame.type === 'end') {
          stop = true
          settle(true)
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
      } catch {} finally {
        try {
          await reader.cancel()
        } catch {}
      }
      if (!settled && !inactive()) settle(true)
    })()
  }

  const reconcileComposedHosts = (stream: ComposedStreamState, hostIds: string[]): void => {
    if (stream.stopped || socketClosed) return
    const desired = new Set(hostIds)
    for (const hostId of [...stream.hosts.keys()]) {
      if (desired.has(hostId)) continue
      removeComposedHost(stream, hostId)
    }
    for (const hostId of hostIds) {
      if (stream.hosts.has(hostId)) continue
      const host: ComposedHostState = {
        hostId,
        controller: null,
        connectionId: null,
        retryTimer: null,
        retryDelayMs: eventsRetryMs,
        stopped: false,
        baselineSettled: false,
        token: 0,
      }
      stream.hosts.set(hostId, host)
      if (stream.endpoint === 'workspace/follow' && !stream.workspaceSourceOrder.includes(hostId)) {
        stream.workspaceSourceOrder.push(hostId)
      }
      connectComposedHost(stream, host)
    }
    stream.hostsKnown = true
    maybeFlushComposedBaseline(stream)
    maybeFinishSearch(stream)
  }

  const parseComposedHostIds = (data: unknown): string[] | null => {
    if (!isRecord(data) || !Array.isArray(data.hosts)) return null
    const ids: string[] = []
    const seen = new Set<string>()
    for (const host of data.hosts) {
      if (!isRecord(host) || typeof host.id !== 'string' || host.id === '') continue
      if (seen.has(host.id)) continue
      seen.add(host.id)
      ids.push(host.id)
    }
    return ids
  }

  const fetchComposedHostIdsOrNull = async (signal: AbortSignal | undefined): Promise<string[] | null> => {
    try {
      const init: RequestInit = {
        method: 'GET',
        headers: { accept: 'application/json' },
        cache: 'no-store',
      }
      if (signal !== undefined) init.signal = signal
      const response = await originalFetch(hubUrl(ROUTE_PATHS.hosts), init)
      if (!response.ok) return null
      const data: unknown = await response.json()
      return parseComposedHostIds(data)
    } catch {
      return null
    }
  }

  const refreshComposedHosts = (stream: ComposedStreamState): void => {
    if (stream.stopped || socketClosed || stream.refreshPending) return
    stream.refreshPending = true
    const generation = stream.refreshGeneration
    const controller = new AbortController()
    stream.refreshController = controller
    const signal = combineSignalWithTimeout(controller.signal, eventsHostsTimeoutMs)
    void (async () => {
      let hostIds: string[] | null = null
      try {
        hostIds = await fetchComposedHostIdsOrNull(signal)
      } finally {
        if (stream.refreshController === controller) stream.refreshController = null
        if (generation === stream.refreshGeneration) stream.refreshPending = false
      }
      if (stream.stopped || socketClosed || generation !== stream.refreshGeneration) return
      if (hostIds !== null) reconcileComposedHosts(stream, hostIds)
      else if (stream.endpoint === 'session/searchStream') {
        stream.hostsKnown = true
        maybeFinishSearch(stream)
      } else {
        maybeFlushComposedBaseline(stream)
      }
    })()
  }

  const openComposedStream = (streamId: string, endpoint: ComposedEndpoint, args: Record<string, unknown>): void => {
    const existing = composedStreams.get(streamId)
    if (existing !== undefined) stopComposedStream(existing)
    const baselineFree = endpoint === 'session/searchStream' || endpoint === 'officePreview/events' || endpoint === 'sessionAutoResume/watch'
    const stream: ComposedStreamState = {
      streamId,
      endpoint,
      args,
      stopped: false,
      hostsKnown: false,
      hosts: new Map(),
      refreshTimer: null,
      refreshController: null,
      refreshPending: false,
      refreshGeneration: 0,
      baselineTimer: null,
      baselineFlushed: baselineFree,
      baselineFlushRequested: false,
      localBaselineSettled: false,
      pending: [],
      localControlBaseline: null,
      localControlExtra: {},
      hostControlBaselines: new Map(),
      localStatusItems: null,
      hostStatusItems: new Map(),
      localWorkspace: null,
      hostWorkspace: new Map(),
      workspaceSourceOrder: [],
      localSearchDone: null,
      localSearchEnded: false,
      remoteSearchDone: new Map(),
      searchDoneEmitted: false,
      localAutoResume: null,
      hostAutoResume: new Map(),
      localChangeStates: null,
      hostChangeStates: new Map(),
    }
    composedStreams.set(streamId, stream)
    if (endpoint === 'session/searchStream') {
      refreshComposedHosts(stream)
      return
    }
    if (endpoint !== 'officePreview/events' && endpoint !== 'sessionAutoResume/watch') {
      stream.baselineTimer = setTimeout(() => {
        stream.baselineTimer = null
        if (stream.stopped || stream.baselineFlushed) return
        stream.baselineFlushRequested = true
        maybeFlushComposedBaseline(stream)
        if (!stream.baselineFlushed) stream.pending = []
      }, baselineTimeoutMs)
    }
    refreshComposedHosts(stream)
    if (eventsRefreshMs > 0) {
      stream.refreshTimer = setInterval(() => refreshComposedHosts(stream), eventsRefreshMs)
    }
  }

  const handleComposedLocalFrame = (stream: ComposedStreamState, frame: Record<string, any>, rawData: unknown): void => {
    if (stream.stopped) return
    if (frame.type === 'item') {
      processLocalComposedValue(stream, frame.value)
      return
    }
    if (frame.type === 'error') {
      if (stream.endpoint === 'session/searchStream') {
        emitMessage(frame)
        stopComposedStream(stream)
        return
      }
      stopComposedStream(stream)
      emitMessage(frame)
      return
    }
    if (frame.type === 'end') {
      if (stream.endpoint === 'session/searchStream') {
        stream.localSearchEnded = true
        if (stream.localSearchDone === null) {
          stream.localSearchDone = { hasMore: false, available: true, complete: true }
        }
        maybeFinishSearch(stream)
        if (stream.searchDoneEmitted && stream.localSearchEnded) composedStreams.delete(stream.streamId)
        return
      }
      stopComposedStream(stream)
      emitMessage(frame)
      return
    }
    if (typeof rawData === 'string') dispatch('message', { data: rawData })
  }

  const abortComposedStreams = (): void => {
    for (const stream of [...composedStreams.values()]) stopComposedStream(stream)
  }

  const sendUplinkBestEffort = async (path: string, body: unknown): Promise<void> => {
    try {
      const response = await originalFetch(hubUrl(path), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      })
      try { await response.body?.cancel() } catch {}
    } catch {}
  }

  const queueRemoteUplink = (
    streamId: string,
    target: { hostId: string; connectionId: string; active: () => boolean },
    message: Extract<RemoteStreamClientMessage, { type: 'item' | 'end' }>,
  ): void => {
    const path = message.type === 'end' ? ROUTE_PATHS.transportStreamEnd : ROUTE_PATHS.transportStreamItem
    const body = message.type === 'end'
      ? { hostId: target.hostId, connectionId: target.connectionId }
      : { hostId: target.hostId, connectionId: target.connectionId, value: message.value }
    const previous = uplinkChains.get(streamId) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(async () => {
      if (socketClosed || !target.active()) return
      await sendUplinkBestEffort(path, body)
    })
    uplinkChains.set(streamId, next)
    void next.finally(() => {
      if (uplinkChains.get(streamId) === next) uplinkChains.delete(streamId)
    })
  }

  const send = (data: any): void => {
    if (typeof data !== 'string') {
      real.send(data)
      return
    }
    let message: RemoteStreamClientMessage
    try {
      message = JSON.parse(data) as RemoteStreamClientMessage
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
        const composed = composedStreams.get(message.streamId)
        if (composed !== undefined) {
          stopComposedStream(composed)
          real.send(data)
          return
        }
      }
      if (typeof message.streamId === 'string') {
        const entry = remoteStreams.get(message.streamId)
        if (entry !== undefined) {
          entry.cancelled = true
          uplinkChains.delete(message.streamId)
          remoteStreams.delete(message.streamId)
          remoteStreamIds.delete(message.streamId)
          try {
            entry.controller.abort()
          } catch {}
          return
        }
        if (remoteStreamIds.has(message.streamId)) return
      }
      real.send(data)
      return
    }
    if (message.type === 'open' && message.endpoint === REMOTE_EVENT_STREAM_ENDPOINT) {
      const streamId = message.streamId
      const payload = message.payload
      if (typeof streamId !== 'string' || streamId === '' || !isRecord(payload) || !isRecord(payload.args)) {
        real.send(data)
        return
      }
      if (eventsStreamId !== null && eventsStreamId !== streamId) {
        try {
          real.send(JSON.stringify({ type: 'cancel', streamId: eventsStreamId }))
        } catch {}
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
    if (message.type === 'open' && isComposedEndpoint(message.endpoint)) {
      const streamId = message.streamId
      const payload = message.payload
      const args = isRecord(payload) && isRecord(payload.args) ? payload.args : {}
      if (typeof streamId !== 'string' || streamId === '') {
        real.send(data)
        return
      }
      openComposedStream(streamId, message.endpoint, args)
      real.send(data)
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
        } catch {}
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
      if (message.type === 'item' && !('value' in message)) return
      const entry = remoteStreams.get(message.streamId)
      if (entry !== undefined) {
        queueRemoteUplink(message.streamId, {
          hostId: entry.hostId,
          connectionId: entry.connectionId,
          active: () => {
            const current = remoteStreams.get(message.streamId)
            return current === entry && !entry.cancelled && !entry.closed && !socketClosed
          },
        }, message)
        return
      }
      const composed = composedStreams.get(message.streamId)
      if (composed !== undefined) {
        if (composed.stopped) return
        for (const host of composed.hosts.values()) {
          const connectionId = host.connectionId
          if (host.stopped || host.controller === null || connectionId === null) continue
          queueRemoteUplink(message.streamId, {
            hostId: host.hostId,
            connectionId,
            active: () => {
              const current = composedStreams.get(message.streamId)
              if (current !== composed || current.stopped || socketClosed) return false
              const currentHost = current.hosts.get(host.hostId)
              return currentHost === host && !host.stopped && host.controller !== null && host.connectionId === connectionId
            },
          }, message)
        }
        return
      }
      if (remoteStreamIds.has(message.streamId)) return
    }
    real.send(data)
  }

  const handleRealMessage = (event: any): void => {
    const data = event?.data
    let handled = false
    if (typeof data === 'string' && composedStreams.size > 0) {
      try {
        const parsed: unknown = JSON.parse(data)
        if (isRecord(parsed) && typeof parsed.streamId === 'string') {
          const frame = parsed as RemoteStreamServerMessage
          const stream = composedStreams.get(frame.streamId)
          if (stream !== undefined) {
            handleComposedLocalFrame(stream, parsed, data)
            handled = true
          }
        }
      } catch {}
    }
    let localReady = false
    if (typeof data === 'string' && eventsStreamId !== null) {
      try {
        const parsed: unknown = JSON.parse(data)
        const frame = parsed as RemoteStreamServerMessage
        if (isRecord(parsed) && frame.type === 'item' && frame.streamId === eventsStreamId
          && isRecord(frame.value) && frame.value.type === REMOTE_EVENT_STREAM_READY.type) {
          localReady = true
        }
      } catch {}
    }
    if (!handled) dispatch('message', { data })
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
      clearRemoteSessionEmitter()
      abortRemoteStreams()
      abortComposedStreams()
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
      clearRemoteSessionEmitter()
      abortRemoteStreams()
      abortComposedStreams()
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
      clearRemoteSessionEmitter()
      abortRemoteStreams()
      abortComposedStreams()
      abortRemoteEvents()
      clearEventState()
      try {
        if (code === undefined) real.close()
        else real.close(code, reason)
      } catch {}
    },
    addEventListener(type: string, handler: (event: any) => void, options?: { once?: boolean }) {
      if (type in listeners) addListener(type as keyof typeof listeners, handler, options)
    },
    removeEventListener(type: string, handler: (event: any) => void) {
      if (type in listeners) removeListener(type as keyof typeof listeners, handler)
    },
  }
}

export function createMuxWebSocket(context: TransportContext, WebSocketImpl: WebSocketConstructor, url: string): any {
  const { currentBaseURI } = context
  let parsed: URL | null = null
  try {
    parsed = new URL(url, currentBaseURI())
  } catch {
    parsed = null
  }
  const isMux = parsed !== null && (parsed.pathname === REMOTE_STREAM_MUX_PATH || parsed.pathname.endsWith(REMOTE_STREAM_MUX_PATH))
  if (!isMux || typeof WebSocketImpl !== 'function') return new WebSocketImpl(url)
  return createMuxSocket(context, WebSocketImpl, url)
}
