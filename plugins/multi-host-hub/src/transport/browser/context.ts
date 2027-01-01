import { API_ROOT } from '../../protocol/routes.js'
import type { RemoteEventClientId, RemoteEventId } from '../../protocol/wire.js'
import type { ClientRequest, ConnectionRpcResult, RpcId, ServerResponse } from '@deepseek-ai/dsh-client-connection'
import type { EnvironmentView, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { isRecord } from './virtual-ids.js'
import type { TransportRouterOptions } from './index.js'

export const API_MARKER = '/api/'

export type FetchLike = (input: any, init?: RequestInit) => Promise<Response>
export type WebSocketConstructor = new (url: string) => any

export type ClientRequestEnvelope = ClientRequest

export interface EventMapEntry {
  hostId: string
  connectionId: string
  remoteClientId: RemoteEventClientId
  remoteEventId: RemoteEventId
}

export interface WorkspaceSourceState {
  items: Map<string, WorkspaceView>
  itemOrder: string[]
  environments: Map<string, EnvironmentView>
  archived: string[]
  pinned: string[]
}

export interface TransportContext {
  originalFetch: FetchLike
  currentBaseURI: () => string
  hubUrl: (path: string) => string
  eventsRefreshMs: number
  eventsRetryMs: number
  eventsRetryMaxMs: number
  eventsHostsTimeoutMs: number
  sessionsTimeoutMs: number
  baselineTimeoutMs: number
  eventMap: Map<string, EventMapEntry>
  hostForResourcePath: (path: string) => string | null
  isLocalWorkspaceResourcePath: (path: string) => boolean
  replaceOwnerHostWorkspacePaths: (owner: object, hostId: string, workspaces: unknown[], environments: unknown[]) => void
  upsertOwnerHostWorkspacePath: (owner: object, hostId: string, workspace: unknown) => void
  removeOwnerHostWorkspacePathById: (owner: object, hostId: string, workspaceId: unknown) => void
  upsertOwnerHostEnvironmentPath: (owner: object, hostId: string, environment: unknown) => void
  removeOwnerHostEnvironmentPath: (owner: object, hostId: string, environmentId: unknown) => void
  clearOwnerHostWorkspacePaths: (owner: object, hostId: string) => void
  releaseOwnerWorkspacePaths: (owner: object) => void
  setLocalWorkspacePathsFromSource: (owner: object, source: WorkspaceSourceState) => void
  setRemoteSessionEmitter: (emitter: ((items: unknown[]) => boolean) | null) => void
  clearRemoteSessionEmitter: (emitter: (items: unknown[]) => boolean) => void
  hasRemoteSessionEmitter: () => boolean
  emitRemoteSessionsAdded: (items: unknown[]) => boolean
  setRemoteSessionStatusEmitter: (emitter: ((sessionId: string, running: boolean) => boolean) | null) => void
  clearRemoteSessionStatusEmitter: (emitter: (sessionId: string, running: boolean) => boolean) => void
  emitRemoteSessionStatus: (sessionId: string, running: boolean) => boolean
  whenRemoteSessionEmitter: (listener: () => void) => () => void
}

export function combineSignalWithTimeout(signal: AbortSignal | null | undefined, timeoutMs: number): AbortSignal | undefined {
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

export function retryableStreamStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429
}

export function resolveUrl(input: any, baseURI: string): URL {
  if (input instanceof URL) return input
  if (typeof input === 'string') return new URL(input, baseURI)
  if (isRecord(input) && typeof input.url === 'string') return new URL(input.url, baseURI)
  throw new TypeError('unsupported fetch input')
}

export function endpointFromPathname(pathname: string): string | null {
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

export function parseClientRequest(init: RequestInit | undefined): ClientRequestEnvelope | null {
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

export function responseHeaders(source: Headers): Headers {
  const headers = new Headers(source)
  headers.delete('content-length')
  headers.delete('content-encoding')
  headers.delete('transfer-encoding')
  return headers
}

export function rebuiltResponse(source: Response, text: string): Response {
  if (source.status === 204 || source.status === 304) {
    return new Response(null, { status: source.status, statusText: source.statusText, headers: responseHeaders(source.headers) })
  }
  return new Response(text, { status: source.status, statusText: source.statusText, headers: responseHeaders(source.headers) })
}

export function jsonServerResponse(rpcId: string, result: ConnectionRpcResult<unknown>): Response {
  const envelope: ServerResponse = { type: 'server-response', rpcId: rpcId as RpcId, result }
  return new Response(JSON.stringify(envelope), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

export function createTransportContext(options: TransportRouterOptions = {}): TransportContext {
  const originalFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const configuredBaseURI = typeof options.baseURI === 'string' && options.baseURI !== '' ? options.baseURI : null
  const currentBaseURI = (): string => {
    if (configuredBaseURI !== null) return configuredBaseURI
    if (typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI !== '') return document.baseURI
    return 'http://localhost/'
  }
  const apiRoot = (options.apiRoot ?? API_ROOT).replace(/\/+$/, '')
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
    : 8000
  const eventsHostsTimeoutMs = typeof options.eventsHostsTimeoutMs === 'number' && Number.isFinite(options.eventsHostsTimeoutMs)
    ? Math.max(1, options.eventsHostsTimeoutMs)
    : 5000
  const baselineTimeoutOption = options.baselineTimeoutMs ?? options.streamBaselineTimeoutMs
  const baselineTimeoutMs = typeof baselineTimeoutOption === 'number' && Number.isFinite(baselineTimeoutOption)
    ? Math.max(1, baselineTimeoutOption)
    : 2000
  const eventMap = new Map<string, EventMapEntry>()
  let remoteSessionEmitter: ((items: unknown[]) => boolean) | null = null
  let remoteSessionStatusEmitter: ((sessionId: string, running: boolean) => boolean) | null = null
  const remoteSessionEmitterWaiters = new Set<() => void>()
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

  return {
    originalFetch,
    currentBaseURI,
    hubUrl,
    eventsRefreshMs,
    eventsRetryMs,
    eventsRetryMaxMs,
    eventsHostsTimeoutMs,
    sessionsTimeoutMs,
    baselineTimeoutMs,
    eventMap,
    hostForResourcePath,
    isLocalWorkspaceResourcePath,
    replaceOwnerHostWorkspacePaths,
    upsertOwnerHostWorkspacePath,
    removeOwnerHostWorkspacePathById,
    upsertOwnerHostEnvironmentPath,
    removeOwnerHostEnvironmentPath,
    clearOwnerHostWorkspacePaths,
    releaseOwnerWorkspacePaths,
    setLocalWorkspacePathsFromSource,
    setRemoteSessionEmitter(emitter) {
      remoteSessionEmitter = emitter
      if (emitter !== null) {
        for (const waiter of [...remoteSessionEmitterWaiters]) {
          remoteSessionEmitterWaiters.delete(waiter)
          try { waiter() } catch {}
        }
      }
    },
    clearRemoteSessionEmitter(emitter) {
      if (remoteSessionEmitter === emitter) remoteSessionEmitter = null
    },
    hasRemoteSessionEmitter() {
      return remoteSessionEmitter !== null
    },
    emitRemoteSessionsAdded(items) {
      return remoteSessionEmitter === null ? false : remoteSessionEmitter(items)
    },
    setRemoteSessionStatusEmitter(emitter) {
      remoteSessionStatusEmitter = emitter
    },
    clearRemoteSessionStatusEmitter(emitter) {
      if (remoteSessionStatusEmitter === emitter) remoteSessionStatusEmitter = null
    },
    emitRemoteSessionStatus(sessionId, running) {
      return remoteSessionStatusEmitter === null ? false : remoteSessionStatusEmitter(sessionId, running)
    },
    whenRemoteSessionEmitter(listener) {
      if (remoteSessionEmitter !== null) {
        listener()
        return () => {}
      }
      remoteSessionEmitterWaiters.add(listener)
      return () => { remoteSessionEmitterWaiters.delete(listener) }
    },
  }
}
