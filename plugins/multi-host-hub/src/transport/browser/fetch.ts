import { PROJECT_MERGE_MARKER, ROUTE_PATHS } from '../../protocol/routes.js'
import {
  FILE_UPLOAD_PATH,
  REMOTE_EVENT_RESULT_ENDPOINT,
} from '../../protocol/wire.js'
import type { RemoteEventResult } from '../../protocol/wire.js'
import type { ConnectionRpcFailure } from '@deepseek-ai/dsh-client-connection'
import type { OfficePreviewAvailability } from '@deepseek-ai/dsh-client-ui-office-frame-forwarding/types'
import type { SessionAutoResumeDecision } from '@deepseek-ai/dsh-session-auto-resume/types'
import { parseVirtualSessionId } from '../../protocol/ids.js'
import {
  collectRemoteSessionItems,
  collectVirtualRefs,
  failureResult,
  isRecord,
  normalizeRpcError,
  rewriteVirtualToRaw,
  virtualizeRpcError,
  virtualizeRpcValue,
} from './virtual-ids.js'
import type { VirtualRef } from './virtual-ids.js'
import {
  combineSignalWithTimeout,
  endpointFromPathname,
  jsonServerResponse,
  parseClientRequest,
  rebuiltResponse,
  resolveUrl,
  responseHeaders,
} from './context.js'
import type { ClientRequestEnvelope, TransportContext } from './context.js'

const SESSION_LIST_RETRY_DELAY_MS = 250
const SESSION_LIST_MAX_ATTEMPTS = 2
const MAX_SESSION_RECOVERY_ATTEMPTS = 5

interface HubSessionsAttempt {
  items: unknown[]
  freshIds: Set<string>
  incomplete: boolean
}

export function createFetchRouter(context: TransportContext): {
  fetch: (input: any, init?: RequestInit) => Promise<Response>
  uploadFetch: (input: any, init?: RequestInit) => Promise<Response>
} {
  const {
    originalFetch,
    hubUrl,
    eventMap,
    sessionsTimeoutMs,
    eventsHostsTimeoutMs,
    eventsRetryMs,
    eventsRetryMaxMs,
    hostForResourcePath,
    isLocalWorkspaceResourcePath,
    currentBaseURI,
  } = context
  const projectMergeEnabled = (globalThis as Record<string, unknown>)[PROJECT_MERGE_MARKER] === true


  const sleep = (ms: number, signal: AbortSignal | null | undefined): Promise<void> => {
    if (ms <= 0) return Promise.resolve()
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      const finish = (): void => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        if (signal !== undefined && signal !== null) signal.removeEventListener('abort', finish)
        resolve()
      }
      timer = setTimeout(finish, ms)
      if (signal !== undefined && signal !== null) {
        if (signal.aborted) finish()
        else signal.addEventListener('abort', finish, { once: true })
      }
    })
  }

  const readHubSessionsOnce = async (signal: AbortSignal | undefined): Promise<HubSessionsAttempt | null> => {
    try {
      const hubInit: RequestInit = {
        method: 'GET',
        headers: { accept: 'application/json' },
        cache: 'no-store',
      }
      if (signal !== undefined) hubInit.signal = signal
      const response = await originalFetch(hubUrl(ROUTE_PATHS.transportSessions), hubInit)
      if (!response.ok) return null
      const data: unknown = await response.json()
      if (!isRecord(data) || !Array.isArray(data.hosts)) return null
      let incomplete = false
      const freshHosts: unknown[] = []
      for (const host of data.hosts) {
        if (!isRecord(host) || typeof host.id !== 'string' || host.id === '' || !Array.isArray(host.items)) {
          incomplete = true
          continue
        }
        if (host.error !== null && host.error !== undefined) incomplete = true
        if (host.stale === true) incomplete = true
        if ((host.error === null || host.error === undefined) && host.stale !== true) freshHosts.push(host)
      }
      const freshIds = new Set<string>()
      for (const item of collectRemoteSessionItems(freshHosts)) {
        if (isRecord(item) && typeof item.sessionId === 'string' && item.sessionId !== '') freshIds.add(item.sessionId)
      }
      return { items: collectRemoteSessionItems(data.hosts), freshIds, incomplete }
    } catch {
      return null
    }
  }

  const fetchHubSessions = async (
    signal: AbortSignal | null | undefined,
  ): Promise<{ items: unknown[] | null; freshIds: Set<string>; incomplete: boolean }> => {
    const deadline = Date.now() + sessionsTimeoutMs
    let last: HubSessionsAttempt | null = null
    let delayMs = SESSION_LIST_RETRY_DELAY_MS
    for (let attempt = 0; attempt < SESSION_LIST_MAX_ATTEMPTS; attempt += 1) {
      if (signal?.aborted === true) break
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      const attemptSignal = combineSignalWithTimeout(signal, remaining)
      const result = await readHubSessionsOnce(attemptSignal)
      if (result !== null) {
        last = result
        if (!result.incomplete || result.items.length > 0) break
      }
      if (attempt === SESSION_LIST_MAX_ATTEMPTS - 1) break
      const wait = Math.min(delayMs, deadline - Date.now())
      if (wait <= 0) break
      await sleep(wait, signal)
      delayMs *= 2
    }
    if (last === null) return { items: null, freshIds: new Set(), incomplete: true }
    return { items: last.items, freshIds: last.freshIds, incomplete: last.incomplete }
  }

  const remoteSessionId = (item: unknown): string | null => {
    if (!isRecord(item) || typeof item.sessionId !== 'string' || item.sessionId === '') return null
    return item.sessionId
  }

  let deliveredRemoteIds = new Set<string>()
  const deliveredRunning = new Map<string, boolean>()
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null
  let recoveryWaitUnsubscribe: (() => void) | null = null
  let recoveryDelayMs = eventsRetryMs
  let recoveryAttempts = 0
  let recoveryToken = 0

  const sanitizeStaleRunning = (items: unknown[], freshIds: Set<string>): unknown[] => {
    let changed = false
    const out = items.map((item) => {
      const id = remoteSessionId(item)
      if (id === null || freshIds.has(id)) return item
      if (!isRecord(item) || typeof item.running !== 'boolean') return item
      const known = deliveredRunning.get(id)
      if (known === undefined || known === item.running) return item
      changed = true
      return { ...item, running: known }
    })
    return changed ? out : items
  }

  const reconcileRemoteRunning = (items: unknown[], updateWithoutEmit: boolean): boolean => {
    // A changed running value is only committed once the $events stream is ready to deliver it.
    let pending = false
    for (const item of items) {
      if (!isRecord(item) || typeof item.sessionId !== 'string' || item.sessionId === '') continue
      if (typeof item.running !== 'boolean') continue
      const sessionId = item.sessionId
      const running = item.running
      const previous = deliveredRunning.get(sessionId)
      if (previous === undefined) {
        deliveredRunning.set(sessionId, running)
        continue
      }
      if (previous === running) continue
      const emitted = context.emitRemoteSessionStatus(sessionId, running)
      if (emitted || updateWithoutEmit) deliveredRunning.set(sessionId, running)
      else pending = true
    }
    return pending
  }

  const setDeliveredRemoteItems = (items: unknown[], pruneRunning: boolean): void => {
    deliveredRemoteIds = new Set()
    for (const item of items) {
      const id = remoteSessionId(item)
      if (id !== null) deliveredRemoteIds.add(id)
    }
    if (pruneRunning) {
      for (const id of deliveredRunning.keys()) {
        if (!deliveredRemoteIds.has(id)) deliveredRunning.delete(id)
      }
    }
    reconcileRemoteRunning(items, true)
  }

  function resetRecoveryBackoff(): void {
    recoveryAttempts = 0
    recoveryDelayMs = eventsRetryMs
  }

  function clearRecoveryWait(): void {
    if (recoveryWaitUnsubscribe === null) return
    const unsubscribe = recoveryWaitUnsubscribe
    recoveryWaitUnsubscribe = null
    try { unsubscribe() } catch {}
  }

  function stopSessionRecovery(): void {
    recoveryToken += 1
    if (recoveryTimer !== null) {
      clearTimeout(recoveryTimer)
      recoveryTimer = null
    }
    clearRecoveryWait()
    resetRecoveryBackoff()
  }

  function waitForRecoveryEmitter(token: number): void {
    if (token !== recoveryToken) return
    clearRecoveryWait()
    let fired = false
    const unsubscribe = context.whenRemoteSessionEmitter(() => {
      fired = true
      recoveryWaitUnsubscribe = null
      if (token !== recoveryToken) return
      void performSessionRecovery(token)
    })
    if (!fired) recoveryWaitUnsubscribe = unsubscribe
  }

  async function performSessionRecovery(token: number): Promise<void> {
    if (token !== recoveryToken) return
    if (!context.hasRemoteSessionEmitter()) {
      waitForRecoveryEmitter(token)
      return
    }
    const result = await fetchHubSessions(undefined)
    if (token !== recoveryToken) return
    let pendingRunning = false
    if (result.items !== null) {
      const items = sanitizeStaleRunning(result.items, result.freshIds)
      const missing = items.filter((item) => {
        const id = remoteSessionId(item)
        return id !== null && !deliveredRemoteIds.has(id)
      })
      if (missing.length > 0 && context.emitRemoteSessionsAdded(missing)) {
        for (const item of missing) {
          const id = remoteSessionId(item)
          if (id !== null) deliveredRemoteIds.add(id)
        }
      }
      const delivered = items.filter((item) => {
        const id = remoteSessionId(item)
        return id !== null && deliveredRemoteIds.has(id)
      })
      pendingRunning = reconcileRemoteRunning(delivered, false)
    }
    const complete = result.items !== null && !result.incomplete && !pendingRunning
    const allDelivered = complete && result.items !== null && result.items.every((item) => {
      const id = remoteSessionId(item)
      return id === null || deliveredRemoteIds.has(id)
    })
    if (allDelivered || recoveryAttempts >= MAX_SESSION_RECOVERY_ATTEMPTS) {
      resetRecoveryBackoff()
      return
    }
    scheduleSessionRecovery()
  }

  function scheduleSessionRecovery(): void {
    if (recoveryTimer !== null || recoveryWaitUnsubscribe !== null) return
    const token = recoveryToken
    recoveryAttempts += 1
    const delay = recoveryDelayMs
    recoveryDelayMs = Math.min(eventsRetryMaxMs, Math.max(eventsRetryMs, recoveryDelayMs * 2))
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null
      if (token !== recoveryToken) return
      if (!context.hasRemoteSessionEmitter()) {
        waitForRecoveryEmitter(token)
        return
      }
      void performSessionRecovery(token)
    }, delay)
  }

  const handleSessionList = async (input: any, init: RequestInit | undefined, request: ClientRequestEnvelope): Promise<Response> => {
    stopSessionRecovery()
    const hubPromise = fetchHubSessions(init?.signal)
    let local: Response
    let text: string
    try {
      local = await originalFetch(input, init)
      text = await local.text()
    } catch (error) {
      const hub = await hubPromise
      const remoteItems = hub.items === null ? null : sanitizeStaleRunning(hub.items, hub.freshIds)
      if (remoteItems === null) {
        if (hub.incomplete) scheduleSessionRecovery()
        throw error
      }
      setDeliveredRemoteItems(remoteItems, !hub.incomplete)
      if (hub.incomplete) scheduleSessionRecovery()
      return jsonServerResponse(request.rpcId, { ok: true, value: { items: remoteItems } })
    }
    const hub = await hubPromise
    const remoteItems = hub.items === null ? null : sanitizeStaleRunning(hub.items, hub.freshIds)
    const remoteOnly = (items: unknown[]): Response => {
      setDeliveredRemoteItems(items, !hub.incomplete)
      if (hub.incomplete) scheduleSessionRecovery()
      return jsonServerResponse(request.rpcId, { ok: true, value: { items } })
    }
    const localOnly = (): Response => {
      setDeliveredRemoteItems([], false)
      if (hub.incomplete) scheduleSessionRecovery()
      return rebuiltResponse(local, text)
    }
    if (!local.ok) return remoteItems === null ? localOnly() : remoteOnly(remoteItems)
    let envelope: unknown
    try {
      envelope = JSON.parse(text)
    } catch {
      return remoteItems === null ? localOnly() : remoteOnly(remoteItems)
    }
    if (!isRecord(envelope) || envelope.type !== 'server-response' || envelope.rpcId !== request.rpcId) {
      return remoteItems === null ? localOnly() : remoteOnly(remoteItems)
    }
    const result = envelope.result
    if (!isRecord(result) || result.ok !== true) return remoteItems === null ? localOnly() : remoteOnly(remoteItems)
    const value = result.value
    if (!isRecord(value) || !Array.isArray(value.items)) return remoteItems === null ? localOnly() : remoteOnly(remoteItems)
    if (remoteItems === null) return localOnly()
    setDeliveredRemoteItems(remoteItems, !hub.incomplete)
    if (hub.incomplete) scheduleSessionRecovery()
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
    args: object,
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
      response = await originalFetch(hubUrl(ROUTE_PATHS.transportRpc), init)
    } catch (error) {
      if (signal?.aborted === true) throw error
      return jsonServerResponse(request.rpcId, failureResult('mhh/carrier', error instanceof Error ? error.message : String(error)))
    }
    if (!response.ok) {
      let data: unknown = null
      try {
        data = await response.json()
      } catch {}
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
      return jsonServerResponse(request.rpcId, { ok: true, value: virtualizeRpcValue(request.method, data.value, hostId) })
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
    if (entry.remoteClientId === null || entry.remoteClientId.length === 0) {
      return jsonServerResponse(request.rpcId, failureResult('events/unavailable', 'events connection is not ready'))
    }
    const rewritten: RemoteEventResult = {
      clientId: entry.remoteClientId,
      eventId: entry.remoteEventId,
      outcome: args.outcome as RemoteEventResult['outcome'],
    }
    return callHubRpc(request, entry.hostId, rewritten, init?.signal, entry.connectionId)
  }

  const handleOfficePreviewAvailability = async (
    input: any,
    init: RequestInit | undefined,
    request: ClientRequestEnvelope,
  ): Promise<Response> => {
    const readLocal = async (): Promise<boolean> => {
      try {
        const response = await originalFetch(input, init)
        if (!response.ok) return false
        const text = await response.text()
        let envelope: unknown
        try {
          envelope = JSON.parse(text)
        } catch {
          return false
        }
        if (!isRecord(envelope) || envelope.type !== 'server-response' || envelope.rpcId !== request.rpcId) return false
        const result = envelope.result
        if (!isRecord(result) || result.ok !== true) return false
        if (!isRecord(result.value)) return false
        return (result.value as Partial<OfficePreviewAvailability>).local === true
      } catch {
        return false
      }
    }
    const readRemotes = async (): Promise<boolean[]> => {
      const hostIds: string[] = []
      try {
        const hostsSignal = combineSignalWithTimeout(init?.signal, eventsHostsTimeoutMs)
        const hostsInit: RequestInit = {
          method: 'GET',
          headers: { accept: 'application/json' },
          cache: 'no-store',
        }
        if (hostsSignal !== undefined) hostsInit.signal = hostsSignal
        const response = await originalFetch(hubUrl(ROUTE_PATHS.hosts), hostsInit)
        if (response.ok) {
          const data: unknown = await response.json()
          if (isRecord(data) && Array.isArray(data.hosts)) {
            const seen = new Set<string>()
            for (const host of data.hosts) {
              if (!isRecord(host) || typeof host.id !== 'string' || host.id === '') continue
              if (seen.has(host.id)) continue
              seen.add(host.id)
              hostIds.push(host.id)
            }
          }
        }
      } catch {}
      return Promise.all(hostIds.map(async (hostId) => {
        try {
          const rpcSignal = combineSignalWithTimeout(init?.signal, sessionsTimeoutMs)
          const rpcInit: RequestInit = {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ hostId, endpoint: 'officePreview/availability', args: {} }),
          }
          if (rpcSignal !== undefined) rpcInit.signal = rpcSignal
          const response = await originalFetch(hubUrl(ROUTE_PATHS.transportRpc), rpcInit)
          if (!response.ok) return false
          const data: unknown = await response.json()
          if (!isRecord(data) || data.ok !== true || !isRecord(data.value)) return false
          return (data.value as Partial<OfficePreviewAvailability>).local === true
        } catch {
          return false
        }
      }))
    }
    const [local, remotes] = await Promise.all([readLocal(), readRemotes()])
    return jsonServerResponse(request.rpcId, { ok: true, value: { local: local || remotes.some(Boolean) } })
  }

  const handleAutoResumeDecide = async (
    input: any,
    init: RequestInit | undefined,
    request: ClientRequestEnvelope,
    args: Record<string, unknown>,
  ): Promise<Response> => {
    const wrapped = isRecord(args.decision)
    const decision = (wrapped ? args.decision : args) as Partial<SessionAutoResumeDecision> & Record<string, unknown>
    const fields = ['resume', 'dismiss', 'acknowledge'] as const
    const local: Record<string, unknown[]> = {}
    const byHost = new Map<string, Record<string, unknown[]>>()
    let hasLocal = false
    let hasRemote = false
    for (const field of fields) {
      const raw = decision[field]
      if (!Array.isArray(raw)) continue
      const localItems: unknown[] = []
      for (const item of raw) {
        if (typeof item !== 'string') continue
        const parsed = parseVirtualSessionId(item)
        if (parsed === null) {
          localItems.push(item)
          hasLocal = true
          continue
        }
        hasRemote = true
        let group = byHost.get(parsed.hostId)
        if (group === undefined) {
          group = {}
          byHost.set(parsed.hostId, group)
        }
        const list = Array.isArray(group[field]) ? group[field] as unknown[] : []
        list.push(parsed.sessionId)
        group[field] = list
      }
      if (localItems.length > 0) local[field] = localItems
    }
    if (!hasLocal && !hasRemote) return originalFetch(input, init)
    const buildDecision = (source: Record<string, unknown[]>): Record<string, unknown> => {
      const out: Record<string, unknown> = { ...decision }
      out.resume = Array.isArray(source.resume) ? source.resume : []
      out.dismiss = Array.isArray(source.dismiss) ? source.dismiss : []
      if (Array.isArray(decision.acknowledge)) {
        out.acknowledge = Array.isArray(source.acknowledge) ? source.acknowledge : []
      }
      return out
    }
    const buildArgs = (source: Record<string, unknown[]>): Record<string, unknown> => {
      const built = buildDecision(source)
      return wrapped ? { ...args, decision: built } : built
    }
    type DecideResult = { ok: true } | { ok: false; error: ConnectionRpcFailure }
    const readResult = (data: unknown): DecideResult => {
      if (!isRecord(data) || !isRecord(data.result)) {
        return { ok: false, error: normalizeRpcError(null, 'mhh/carrier', 'invalid response') }
      }
      const result = data.result
      if (result.ok === true) return { ok: true }
      return { ok: false, error: normalizeRpcError(result.error, 'remote-error', 'remote call failed') }
    }
    const tasks: Promise<DecideResult>[] = []
    if (hasLocal) {
      tasks.push((async (): Promise<DecideResult> => {
        try {
          const payloadRecord = isRecord(request.payload) ? request.payload : {}
          const body = JSON.stringify({
            type: 'client-request',
            rpcId: request.rpcId,
            method: request.method,
            payload: { ...payloadRecord, args: buildArgs(local) },
          })
          const response = await originalFetch(input, { ...(init ?? {}), body })
          if (!response.ok) {
            return { ok: false, error: normalizeRpcError(null, 'mhh/carrier', `HTTP ${response.status}`) }
          }
          let data: unknown
          try {
            data = await response.json()
          } catch {
            return { ok: false, error: normalizeRpcError(null, 'mhh/carrier', 'invalid local response') }
          }
          return readResult(data)
        } catch (error) {
          if (init?.signal?.aborted === true) throw error
          return { ok: false, error: normalizeRpcError(null, 'mhh/carrier', error instanceof Error ? error.message : String(error)) }
        }
      })())
    }
    for (const [hostId, group] of byHost) {
      tasks.push((async (): Promise<DecideResult> => {
        const response = await callHubRpc(request, hostId, buildArgs(group), init?.signal)
        let data: unknown
        try {
          data = await response.json()
        } catch {
          return { ok: false, error: normalizeRpcError(null, 'mhh/carrier', 'invalid hub response') }
        }
        return readResult(data)
      })())
    }
    const results = await Promise.all(tasks)
    const failure = results.find((result): result is Extract<DecideResult, { ok: false }> => !result.ok)
    if (failure !== undefined) return jsonServerResponse(request.rpcId, { ok: false, error: failure.error })
    return jsonServerResponse(request.rpcId, { ok: true, value: undefined })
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
    if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT && request.method === REMOTE_EVENT_RESULT_ENDPOINT) return handleEventsResult(input, init, request)
    if (request.method === 'officePreview/availability') return handleOfficePreviewAvailability(input, init, request)
    const args = isRecord(request.payload) && isRecord(request.payload.args) ? request.payload.args : null
    if (args === null) return originalFetch(input, init)
    if (request.method === 'sessionAutoResume/decide') return handleAutoResumeDecide(input, init, request, args)
    if (request.method === 'workspace/checkResources') {
      const requestRecord = isRecord(args.request) ? args.request : args
      const resources = Array.isArray(requestRecord.resources) ? requestRecord.resources : []
      const paths: string[] = []
      for (const resource of resources) {
        if (!isRecord(resource) || typeof resource.path !== 'string' || resource.path === '') continue
        paths.push(resource.path)
      }
      let targetHost: string | null = null
      const localMatch = paths.some(path => isLocalWorkspaceResourcePath(path))
      if (!localMatch) {
        for (const path of paths) {
          targetHost = hostForResourcePath(path)
          if (targetHost !== null) break
        }
      }
      if (targetHost !== null) return callHubRpc(request, targetHost, rewriteVirtualToRaw(args, targetHost), init?.signal)
    }
    if (projectMergeEnabled && request.method === 'session/create') {
      const requestRecord = isRecord(args.request) ? args.request : null
      const workspaceId = requestRecord !== null && typeof requestRecord.workspaceId === 'string' ? requestRecord.workspaceId : ''
      const sessionId = requestRecord !== null && typeof requestRecord.sessionId === 'string' ? requestRecord.sessionId : ''
      if (requestRecord !== null && workspaceId !== '' && sessionId !== '') {
        const workspaceHost = parseVirtualSessionId(workspaceId)?.hostId ?? null
        const sessionHost = parseVirtualSessionId(sessionId)?.hostId ?? null
        if (workspaceHost !== sessionHost) {
          const modifiedRequest: Record<string, unknown> = { ...requestRecord }
          delete modifiedRequest.sessionId
          const modifiedArgs = { ...args, request: modifiedRequest }
          if (workspaceHost !== null) {
            return callHubRpc(request, workspaceHost, rewriteVirtualToRaw(modifiedArgs, workspaceHost), init?.signal)
          }
          const payloadRecord = isRecord(request.payload) ? request.payload : {}
          const body = JSON.stringify({
            type: request.type,
            rpcId: request.rpcId,
            method: request.method,
            payload: { ...payloadRecord, args: modifiedArgs },
          })
          return originalFetch(input, { ...(init ?? {}), body })
        }
      }
    }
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

  const uploadFetch = async (input: any, init?: RequestInit): Promise<Response> => {
    let url: URL
    try {
      url = resolveUrl(input, currentBaseURI())
    } catch {
      return originalFetch(input, init)
    }
    if (!url.pathname.endsWith(FILE_UPLOAD_PATH)) return originalFetch(input, init)
    const sessionId = url.searchParams.get('sessionId')
    if (sessionId === null || sessionId === '') return originalFetch(input, init)
    const parsed = parseVirtualSessionId(sessionId)
    if (parsed === null) return originalFetch(input, init)
    const target = new URL(hubUrl(ROUTE_PATHS.transportUpload))
    target.searchParams.set('hostId', parsed.hostId)
    target.searchParams.set('sessionId', parsed.sessionId)
    const name = url.searchParams.get('name')
    if (name !== null) target.searchParams.set('name', name)
    const mediaType = url.searchParams.get('mediaType')
    if (mediaType !== null) target.searchParams.set('mediaType', mediaType)
    const forward: RequestInit & { duplex?: 'half' } = { ...(init ?? {}) }
    forward.method = init?.method ?? 'POST'
    if (forward.duplex === undefined && typeof ReadableStream !== 'undefined' && init?.body instanceof ReadableStream) {
      forward.duplex = 'half'
    }
    return originalFetch(target.toString(), forward)
  }

  return { fetch, uploadFetch }
}
