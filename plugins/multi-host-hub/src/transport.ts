/**
 * Browser transport router that lets remote DSH Sessions open in the built-in
 * conversation UI. It wraps the client's `__DSH_TRANSPORT__` fetch and
 * `/api/remote.mux` WebSocket, routing virtual Session ids to the hub.
 */
import { VIRTUAL_SESSION_PREFIX, parseVirtualSessionId, virtualSessionId } from './virtual-session.js'
import {
  REMOTE_EVENT_RESULT_ENDPOINT,
  REMOTE_EVENT_STREAM_ENDPOINT,
  REMOTE_EVENT_STREAM_PAYLOAD,
  REMOTE_EVENT_STREAM_READY,
  REMOTE_STREAM_MUX_PATH,
} from '@deepseek-ai/dsh-api-gateway/stream-protocol'
import { FILE_UPLOAD_PATH } from '@deepseek-ai/dsh-client-file-upload/src/protocol.ts'
import type {
  RemoteEventAgentId,
  RemoteEventClientId,
  RemoteEventDownlinkFrame,
  RemoteEventEmitFrame,
  RemoteEventId,
  RemoteEventResult,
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
import type {
  SessionControlFrame,
  SessionFollowFrame,
  SessionSearchFrame,
  SessionSearchStreamRequest,
  SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionReadFrame } from '@deepseek-ai/dsh-client-ui-session-status/types'
import type {
  EnvironmentView,
  WorkspaceBaseline,
  WorkspaceFollowFrame,
  WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/types'
import type {
  OfficeDocumentEvent,
  OfficeDocumentStatus,
  OfficeOpenProgress,
  OfficePreviewAvailability,
} from '@deepseek-ai/dsh-client-ui-office-frame-forwarding/types'
import type { SessionAutoResumeDecision, SessionAutoResumeView } from '@deepseek-ai/dsh-session-auto-resume/types'
import type { JobFollowFrame, JobListFrame, JobView } from '@deepseek-ai/dsh-api-job-controller/types'
import type { SessionToolResultValue } from '@deepseek-ai/dsh-client-ui-trajectory/types'

export { VIRTUAL_SESSION_PREFIX, parseVirtualSessionId, virtualSessionId }

export const ID_KEYS = [
  'sessionId',
  'agentId',
  'parentSessionId',
  'childSessionId',
  'parentSession',
  'workspaceFileScopeId',
  'workspaceId',
  'environmentId',
  'defaultEnvironmentId',
  'sessionIds',
  'archivedSessionIds',
  'pinnedSessionIds',
  'newlyArchivedSessionIds',
  'workspaceIds',
  'beforeWorkspaceId',
  'beforeSessionId',
  'childId',
  'documentId',
  'jobId',
  'runId',
] as const
const ID_KEY_SET: ReadonlySet<string> = new Set(ID_KEYS)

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
  baselineTimeoutMs?: number
  streamBaselineTimeoutMs?: number
}

export interface TransportRouter {
  fetch: (input: any, init?: RequestInit) => Promise<Response>
  createWebSocket: (url: string) => any
  uploadFetch: (input: any, init?: RequestInit) => Promise<Response>
}

interface VirtualRef {
  hostId: string
  sessionId: string
}

type ClientRequestEnvelope = ClientRequest

interface RemoteStreamEntry {
  controller: AbortController
  cancelled: boolean
  closed: boolean
  hostId: string
  connectionId: string
  endpoint: string
}

interface EventMapEntry {
  hostId: string
  connectionId: string
  remoteClientId: RemoteEventClientId
  remoteEventId: RemoteEventId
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

type ComposedEndpoint = 'session/control' | 'sessionStatus/follow' | 'workspace/follow' | 'session/searchStream' | 'officePreview/events' | 'sessionAutoResume/watch'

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

interface WorkspaceSourceState {
  items: Map<string, WorkspaceView>
  itemOrder: string[]
  environments: Map<string, EnvironmentView>
  archived: string[]
  pinned: string[]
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
}

const MAX_REMOTE_EVENT_PENDING = 1000
const MAX_COMPOSED_PENDING = 1000

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

function randomStreamConnectionId(): string {
  const globals = globalThis as { crypto?: { randomUUID?: () => string } }
  const uuid = typeof globals.crypto?.randomUUID === 'function'
    ? globals.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `mhh-stream-${uuid}`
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
  return { type: 'client-request', rpcId: message.rpcId as RpcId, method: message.method, payload: message.payload }
}

const CONTENT_KEYS: ReadonlySet<string> = new Set([
  'content', 'text', 'arguments', 'data', 'meta', 'payload', 'records', 'chunks', 'output',
  'excerpt', 'message', 'reason', 'title', 'name', 'label', 'path', 'description',
  'toolResults', 'value', 'snippet', 'highlights', 'query', 'prompt', 'input', 'body',
  'cwd', 'assistantStream',
])

function isIdKey(key: string): boolean {
  return ID_KEY_SET.has(key) || /(?:Id|Ids)$/.test(key) || key === 'parentSession' || key === 'childId'
}

function isContentKey(key: string): boolean {
  return CONTENT_KEYS.has(key)
}

function collectVirtualRefsFromIdValue(value: unknown, out: VirtualRef[]): void {
  if (typeof value === 'string') {
    const parsed = parseVirtualSessionId(value)
    if (parsed !== null) out.push(parsed)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectVirtualRefsFromIdValue(item, out)
    return
  }
  if (!isRecord(value)) return
  for (const raw of Object.values(value)) collectVirtualRefsFromIdValue(raw, out)
}

function collectVirtualRefs(value: unknown, out: VirtualRef[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectVirtualRefs(item, out)
    return
  }
  if (!isRecord(value)) return
  for (const [key, raw] of Object.entries(value)) {
    if (isIdKey(key)) collectVirtualRefsFromIdValue(raw, out)
    else if (isContentKey(key)) continue
    else collectVirtualRefs(raw, out)
  }
}

function rewriteVirtualToRawIdValue(value: unknown, hostId: string): any {
  if (typeof value === 'string') {
    const parsed = parseVirtualSessionId(value)
    return parsed !== null && parsed.hostId === hostId ? parsed.sessionId : value
  }
  if (Array.isArray(value)) return value.map(item => rewriteVirtualToRawIdValue(item, hostId))
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    out[key] = rewriteVirtualToRawIdValue(raw, hostId)
  }
  return out
}

function rewriteVirtualToRaw(value: unknown, hostId: string): any {
  if (Array.isArray(value)) return value.map(item => rewriteVirtualToRaw(item, hostId))
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (isIdKey(key)) out[key] = rewriteVirtualToRawIdValue(raw, hostId)
    else if (isContentKey(key)) out[key] = raw
    else out[key] = rewriteVirtualToRaw(raw, hostId)
  }
  return out
}

function toVirtualId(hostId: string, raw: string): string {
  if (raw === '' || raw.startsWith(VIRTUAL_SESSION_PREFIX)) return raw
  const virtual = virtualSessionId(hostId, raw)
  return virtual === '' ? raw : virtual
}

function virtualizeStructured(value: unknown, hostId: string): unknown {
  if (Array.isArray(value)) return value.map(item => virtualizeStructured(item, hostId))
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (isContentKey(key)) {
      out[key] = raw
      continue
    }
    if (key === 'subagentCatalog') {
      if (Array.isArray(raw)) {
        out[key] = raw.map(entry => (isRecord(entry) && typeof entry.id === 'string'
          ? { ...entry, id: toVirtualId(hostId, entry.id) }
          : virtualizeStructured(entry, hostId)))
      } else {
        out[key] = virtualizeStructured(raw, hostId)
      }
      continue
    }
    if (isIdKey(key)) {
      if (typeof raw === 'string') out[key] = toVirtualId(hostId, raw)
      else if (Array.isArray(raw)) {
        out[key] = raw.map(item => (typeof item === 'string' ? toVirtualId(hostId, item) : virtualizeStructured(item, hostId)))
      } else {
        out[key] = virtualizeStructured(raw, hostId)
      }
      continue
    }
    out[key] = virtualizeStructured(raw, hostId)
  }
  return out
}

function virtualizeSessionWireHeader(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = { ...value }
  for (const key of ['id', 'sessionId', 'parentSession', 'parentSessionId', 'childSessionId', 'childId']) {
    if (typeof out[key] === 'string') out[key] = toVirtualId(hostId, out[key] as string)
  }
  return out
}

function virtualizeSessionEventEntry(value: unknown, hostId: string): unknown {
  if (!isRecord(value) || value.type !== 'event' || !isRecord(value.event)) return value
  const event = value.event
  if (event.type !== 'subagent/catalog' || !isRecord(event.data) || typeof event.data.childId !== 'string') return value
  return {
    ...value,
    event: {
      ...event,
      data: { ...event.data, childId: toVirtualId(hostId, event.data.childId) },
    },
  }
}

function virtualizeProjectionBaseline(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = { ...value }
  if (isRecord(out.values)) out.values = virtualizeStructured(out.values, hostId)
  return out
}

function virtualizeSessionFollowSnapshot(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const snapshot = value as Extract<SessionFollowFrame, { type: 'snapshot' }>
  const out: Record<string, unknown> = { ...snapshot }
  if (isRecord(snapshot.header)) out.header = virtualizeSessionWireHeader(snapshot.header, hostId)
  if (Array.isArray(snapshot.records)) out.records = snapshot.records.map(record => virtualizeSessionEventEntry(record, hostId))
  if (isRecord(snapshot.projections)) out.projections = virtualizeProjectionBaseline(snapshot.projections, hostId)
  return out
}

function virtualizeSessionEventsPage(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = { ...value }
  if (Array.isArray(out.records)) out.records = out.records.map(record => virtualizeSessionEventEntry(record, hostId))
  return out
}

function virtualizeJobView(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const job = value as Partial<JobView>
  const out: Record<string, unknown> = { ...job }
  if (typeof job.id === 'string') out.id = toVirtualId(hostId, job.id)
  if (typeof job.owner === 'string') out.owner = toVirtualId(hostId, job.owner)
  return out
}

function virtualizeJobStreamValue(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const frame = value as Partial<JobListFrame> | Partial<JobFollowFrame>
  const out: Record<string, unknown> = { ...frame }
  if ('jobs' in frame && Array.isArray(frame.jobs)) out.jobs = frame.jobs.map(job => virtualizeJobView(job, hostId))
  if ('job' in frame && isRecord(frame.job)) out.job = virtualizeJobView(frame.job, hostId)
  return out
}

function virtualizeStreamValue(value: unknown, hostId: string, endpoint = ''): unknown {
  if (endpoint.startsWith('job/')) return virtualizeJobStreamValue(value, hostId)
  if (endpoint.startsWith('officePreview/')) {
    const frame = value as OfficeOpenProgress | OfficeDocumentEvent | OfficeDocumentStatus
    return virtualizeStructured(frame, hostId)
  }
  if (endpoint.startsWith('toolResults/')) {
    const result = value as SessionToolResultValue
    return virtualizeStructured(result, hostId)
  }
  if (endpoint === 'sessionAutoResume/watch') {
    const view = value as SessionAutoResumeView
    return virtualizeStructured(view, hostId)
  }
  if (!isRecord(value) || typeof value.type !== 'string') return value
  if (value.type === 'snapshot') return virtualizeSessionFollowSnapshot(value, hostId)
  if (value.type === 'event') return virtualizeSessionEventEntry(value, hostId)
  return value
}

function virtualizeRpcValue(endpoint: string, value: unknown, hostId: string): unknown {
  if (endpoint === 'session/events') return virtualizeSessionEventsPage(value, hostId)
  if (endpoint.startsWith('job/')) return virtualizeJobStreamValue(value, hostId)
  return virtualizeStructured(value, hostId)
}

function normalizeRpcError(raw: unknown, fallbackCode: string, fallbackMessage: string): ConnectionRpcFailure {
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

type RpcFailureResult = Extract<ConnectionRpcResult<unknown>, { ok: false }>

function failureResult(code: string, message: string, details: Record<string, unknown> = {}): RpcFailureResult {
  return { ok: false, error: { code, message, details } }
}

function virtualizeRpcError(
  error: ConnectionRpcFailure,
  hostId: string,
): ConnectionRpcFailure {
  return { ...error, details: virtualizeStructured(error.details, hostId) as Record<string, unknown> }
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
      const summary = raw as Partial<SessionSummary>
      hostItems.push(virtualizeStructured(summary, host.id) as Record<string, unknown>)
    }
    hostItems.sort((left, right) => {
      const l = typeof left.updatedAt === 'number' && Number.isFinite(left.updatedAt) ? left.updatedAt : 0
      const r = typeof right.updatedAt === 'number' && Number.isFinite(right.updatedAt) ? right.updatedAt : 0
      return r - l
    })
    items.push(...hostItems)
  }
  items.sort((left, right) => {
    const l = isRecord(left) && typeof left.updatedAt === 'number' && Number.isFinite(left.updatedAt) ? left.updatedAt : 0
    const r = isRecord(right) && typeof right.updatedAt === 'number' && Number.isFinite(right.updatedAt) ? right.updatedAt : 0
    return r - l
  })
  return items
}

function jsonServerResponse(rpcId: string, result: ConnectionRpcResult<unknown>): Response {
  const envelope: ServerResponse = { type: 'server-response', rpcId: rpcId as RpcId, result }
  return new Response(JSON.stringify(envelope), {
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
  const baselineTimeoutOption = options.baselineTimeoutMs ?? options.streamBaselineTimeoutMs
  const baselineTimeoutMs = typeof baselineTimeoutOption === 'number' && Number.isFinite(baselineTimeoutOption)
    ? Math.max(1, baselineTimeoutOption)
    : 2000
  const eventMap = new Map<string, EventMapEntry>()
  const workspacePathOwners = new Map<object, Map<string, Map<string, Set<string>>>>()
  const localWorkspacePathOwners = new Map<object, Set<string>>()

  const ownerHostEntries = (owner: object, hostId: string): Map<string, Set<string>> => {
    let hosts = workspacePathOwners.get(owner)
    if (hosts === undefined) {
      hosts = new Map()
      workspacePathOwners.set(owner, hosts)
    }
    let entries = hosts.get(hostId)
    if (entries === undefined) {
      entries = new Map()
      hosts.set(hostId, entries)
    }
    return entries
  }
  const setOwnerHostWorkspacePath = (owner: object, hostId: string, key: string, paths: string[]): void => {
    const entries = ownerHostEntries(owner, hostId)
    const set = new Set<string>()
    for (const path of paths) if (path !== '') set.add(path)
    if (set.size === 0) entries.delete(key)
    else entries.set(key, set)
  }
  const removeOwnerHostWorkspacePath = (owner: object, hostId: string, key: string): void => {
    const hosts = workspacePathOwners.get(owner)
    const entries = hosts?.get(hostId)
    if (hosts === undefined || entries === undefined) return
    entries.delete(key)
    if (entries.size === 0) {
      hosts.delete(hostId)
      if (hosts.size === 0) workspacePathOwners.delete(owner)
    }
  }
  const clearOwnerHostWorkspacePaths = (owner: object, hostId: string): void => {
    const hosts = workspacePathOwners.get(owner)
    if (hosts === undefined) return
    hosts.delete(hostId)
    if (hosts.size === 0) workspacePathOwners.delete(owner)
  }
  const releaseOwnerWorkspacePaths = (owner: object): void => {
    workspacePathOwners.delete(owner)
    localWorkspacePathOwners.delete(owner)
  }
  const hostForResourcePath = (path: string): string | null => {
    for (const hosts of workspacePathOwners.values()) {
      for (const [hostId, entries] of hosts) {
        for (const paths of entries.values()) {
          if (paths.has(path)) return hostId
        }
      }
    }
    return null
  }
  const isLocalWorkspaceResourcePath = (path: string): boolean => {
    for (const paths of localWorkspacePathOwners.values()) {
      if (paths.has(path)) return true
    }
    return false
  }
  const workspacePathKey = (workspaceId: unknown): string => `w:${typeof workspaceId === 'string' ? workspaceId : ''}`
  const environmentPathKey = (environmentId: unknown): string => `e:${typeof environmentId === 'string' ? environmentId : ''}`
  const workspaceResourcePaths = (workspace: unknown): string[] => {
    if (!isRecord(workspace) || typeof workspace.path !== 'string' || workspace.path === '') return []
    return [workspace.path]
  }
  const environmentResourcePaths = (environment: unknown): string[] => {
    if (!isRecord(environment) || !Array.isArray(environment.resources)) return []
    const paths: string[] = []
    for (const resource of environment.resources) {
      if (isRecord(resource) && typeof resource.path === 'string' && resource.path !== '') paths.push(resource.path)
    }
    return paths
  }
  const replaceOwnerHostWorkspacePaths = (owner: object, hostId: string, workspaces: unknown[], environments: unknown[]): void => {
    clearOwnerHostWorkspacePaths(owner, hostId)
    for (const workspace of workspaces) {
      if (!isRecord(workspace)) continue
      setOwnerHostWorkspacePath(owner, hostId, workspacePathKey(workspace.workspaceId), workspaceResourcePaths(workspace))
    }
    for (const environment of environments) {
      if (!isRecord(environment)) continue
      setOwnerHostWorkspacePath(owner, hostId, environmentPathKey(environment.environmentId), environmentResourcePaths(environment))
    }
  }
  const upsertOwnerHostWorkspacePath = (owner: object, hostId: string, workspace: unknown): void => {
    if (!isRecord(workspace)) return
    setOwnerHostWorkspacePath(owner, hostId, workspacePathKey(workspace.workspaceId), workspaceResourcePaths(workspace))
  }
  const removeOwnerHostWorkspacePathById = (owner: object, hostId: string, workspaceId: unknown): void => {
    removeOwnerHostWorkspacePath(owner, hostId, workspacePathKey(workspaceId))
  }
  const upsertOwnerHostEnvironmentPath = (owner: object, hostId: string, environment: unknown): void => {
    if (!isRecord(environment)) return
    setOwnerHostWorkspacePath(owner, hostId, environmentPathKey(environment.environmentId), environmentResourcePaths(environment))
  }
  const removeOwnerHostEnvironmentPath = (owner: object, hostId: string, environmentId: unknown): void => {
    removeOwnerHostWorkspacePath(owner, hostId, environmentPathKey(environmentId))
  }
  const setLocalWorkspacePaths = (owner: object, workspaces: unknown[], environments: unknown[]): void => {
    const paths = new Set<string>()
    for (const workspace of workspaces) {
      for (const path of workspaceResourcePaths(workspace)) paths.add(path)
    }
    for (const environment of environments) {
      for (const path of environmentResourcePaths(environment)) paths.add(path)
    }
    if (paths.size === 0) localWorkspacePathOwners.delete(owner)
    else localWorkspacePathOwners.set(owner, paths)
  }
  const setLocalWorkspacePathsFromSource = (owner: object, source: WorkspaceSourceState): void => {
    setLocalWorkspacePaths(owner, [...source.items.values()], [...source.environments.values()])
  }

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
        const response = await originalFetch(hubUrl('/hosts'), hostsInit)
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
      } catch {
        // A failed host list falls back to the local answer.
      }
      return Promise.all(hostIds.map(async (hostId) => {
        try {
          const rpcSignal = combineSignalWithTimeout(init?.signal, sessionsTimeoutMs)
          const rpcInit: RequestInit = {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ hostId, endpoint: 'officePreview/availability', args: {} }),
          }
          if (rpcSignal !== undefined) rpcInit.signal = rpcSignal
          const response = await originalFetch(hubUrl('/transport/rpc'), rpcInit)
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
    const target = new URL(hubUrl('/transport/upload'))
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
          response = await originalFetch(hubUrl('/transport/stream'), {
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
          response = await originalFetch(hubUrl('/transport/stream'), {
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

    const composedStreams = new Map<string, ComposedStreamState>()
    const isComposedEndpoint = (endpoint: unknown): endpoint is ComposedEndpoint =>
      endpoint === 'session/control'
      || endpoint === 'sessionStatus/follow'
      || endpoint === 'workspace/follow'
      || endpoint === 'session/searchStream'
      || endpoint === 'officePreview/events'
      || endpoint === 'sessionAutoResume/watch'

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
    const mergedWorkspaceBaselineValue = (stream: ComposedStreamState): Record<string, unknown> => {
      const items: unknown[] = []
      const environments: unknown[] = []
      const archived: string[] = []
      const pinned: string[] = []
      const seenItems = new Set<string>()
      const seenEnvironments = new Set<string>()
      for (const key of stream.workspaceSourceOrder) {
        const source = workspaceSourceFor(stream, key)
        if (source === null) continue
        for (const id of source.itemOrder) {
          const item = source.items.get(id)
          if (item === undefined || seenItems.has(id)) continue
          seenItems.add(id)
          items.push(item)
        }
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
    const queueComposedValue = (stream: ComposedStreamState, value: unknown): void => {
      if (stream.stopped) return
      if (stream.baselineFlushed) emitComposedItem(stream, value)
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
      for (const value of pending) emitComposedItem(stream, value)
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
      } catch {
        // Already aborted.
      }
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
        return { type: 'replace', value: mergedWorkspaceBaselineValue(stream) }
      }
      if (converted.type === 'upsert') {
        upsertOwnerHostWorkspacePath(stream, hostId, converted.workspace)
        return { type: 'upsert', workspace: converted.workspace }
      }
      if (converted.type === 'remove') {
        removeOwnerHostWorkspacePathById(stream, hostId, converted.workspaceId)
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
        } catch {
          // Already aborted.
        }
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
        } catch {
          // Already aborted.
        }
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
          response = await originalFetch(hubUrl('/transport/stream'), {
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
          } catch {
            // The body is already released.
          }
          return
        }
        if (!response.ok || response.body === null) {
          try {
            await response.body?.cancel()
          } catch {
            // The body is already released.
          }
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
        } catch {
          // Aborts and carrier failures settle below.
        } finally {
          try {
            await reader.cancel()
          } catch {
            // The reader is already released.
          }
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
          const init: RequestInit = {
            method: 'GET',
            headers: { accept: 'application/json' },
            cache: 'no-store',
          }
          if (signal !== undefined) init.signal = signal
          const response = await originalFetch(hubUrl('/hosts'), init)
          if (response.ok) {
            const data: unknown = await response.json()
            hostIds = parseComposedHostIds(data)
          }
        } catch {
          // The refresh timer retries; the baseline timeout bounds the wait.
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

    const queueRemoteUplink = (
      streamId: string,
      target: { hostId: string; connectionId: string; active: () => boolean },
      message: Extract<RemoteStreamClientMessage, { type: 'item' | 'end' }>,
    ): void => {
      const path = message.type === 'end' ? '/transport/stream/end' : '/transport/stream/item'
      const body = message.type === 'end'
        ? { hostId: target.hostId, connectionId: target.connectionId }
        : { hostId: target.hostId, connectionId: target.connectionId, value: message.value }
      const previous = uplinkChains.get(streamId) ?? Promise.resolve()
      const next = previous.catch(() => {}).then(async () => {
        if (socketClosed || !target.active()) return
        try {
          const response = await originalFetch(hubUrl(path), {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(body),
          })
          try { await response.body?.cancel() } catch { /* nothing to read */ }
        } catch {
          // Uplink carrier failures do not tear down the stream.
        }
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
        } catch {
          // Non-JSON frames are forwarded unchanged.
        }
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
        } catch {
          // Non-JSON frames are forwarded unchanged.
        }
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
        abortRemoteStreams()
        abortComposedStreams()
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
    const isMux = parsed !== null && (parsed.pathname === REMOTE_STREAM_MUX_PATH || parsed.pathname.endsWith(REMOTE_STREAM_MUX_PATH))
    if (!isMux || typeof WebSocketImpl !== 'function') return new WebSocketImpl(url)
    return createMuxSocket(url)
  }

  return { fetch, createWebSocket, uploadFetch }
}

/** Install the router into `__DSH_TRANSPORT__` unless a transport already exists. */
export function installTransport(options: TransportRouterOptions = {}): TransportRouter | null {
  const globals = globalThis as {
    __DSH_TRANSPORT__?: unknown
    __DSH_MULTI_HOST_TRANSPORT__?: unknown
    __DSH_FILE_UPLOAD__?: { fetch?: unknown }
  }
  if (globals.__DSH_TRANSPORT__ !== undefined) return null
  const router = createTransportRouter(options)
  globals.__DSH_TRANSPORT__ = { fetch: router.fetch, createWebSocket: router.createWebSocket }
  if (globals.__DSH_FILE_UPLOAD__ === undefined) {
    globals.__DSH_FILE_UPLOAD__ = { fetch: router.uploadFetch }
  }
  globals.__DSH_MULTI_HOST_TRANSPORT__ = true
  return router
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  installTransport()
}
