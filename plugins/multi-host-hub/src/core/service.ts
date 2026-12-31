import { createHash } from 'node:crypto'
import {
  MAX_UPLOAD_MEDIA_TYPE_LENGTH,
  MAX_UPLOAD_NAME_LENGTH,
  CACHE_INVALIDATING_ENDPOINTS,
  isAllowedRpcEndpoint,
  isAllowedStreamEndpoint,
  normalizeUploadParam,
} from '../protocol/contracts.js'
import type { HostView, UploadQuery } from '../protocol/contracts.js'
import { REMOTE_EVENT_RESULT_ENDPOINT, REMOTE_EVENT_STREAM_ENDPOINT } from '../protocol/wire.js'
import { HostError, HubError } from '../protocol/errors.js'
import type { RemoteRpcResult } from '../protocol/errors.js'
import { isRecord, normalizeConnectionId, normalizeSessionId } from '../protocol/http.js'
import type { MultiHostHub, MultiHostRemote, StatusStream } from '../protocol/service.js'
import type { HostEntry } from './types.js'

export type { MultiHostHub, MultiHostRemote } from '../protocol/service.js'

export interface ServiceDeps {
  hostViews: () => HostView[]
  findHost: (id: string) => HostEntry | undefined
  refreshHosts: () => Promise<void>
  invalidateAggregate: () => void
  onInvalidate: (listener: () => void) => () => void
  onSessionCompleted: (listener: (completion: {
    hostId: string
    sessionId: string
    completedTurn: number
    failed: boolean
  }) => void) => () => void
  listSessions: (hostId: string, signal?: AbortSignal) => Promise<unknown[]>
  callRemoteRaw: (hostId: string, endpoint: string, args: object, signal: AbortSignal | undefined) => Promise<RemoteRpcResult>
  openRemoteStreamRaw: (hostId: string, endpoint: string, args: object, signal: AbortSignal | undefined) => Promise<StatusStream>
  openRemoteEvents: (hostId: string, connectionId: string, signal: AbortSignal | undefined) => Promise<StatusStream>
  callRemoteEventsResult: (hostId: string, connectionId: string, args: object, signal: AbortSignal | undefined) => Promise<RemoteRpcResult>
  upload: (hostId: string, sessionId: string, query: UploadQuery, request: Request) => Promise<Response>
  hasEventConnection: (hostId: string, connectionId: string) => boolean
}

export function createMultiHostHubService(deps: ServiceDeps): MultiHostHub {
  function createRemote(hostId: string): MultiHostRemote {
    async function call(endpoint: string, args: object, signal?: AbortSignal): Promise<RemoteRpcResult> {
      if (!isAllowedRpcEndpoint(endpoint)) throw new HubError('bad-request', 'endpoint is not allowed')
      if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT) throw new HubError('bad-request', 'use eventsResult for $events/result')
      if (!isRecord(args)) throw new HubError('bad-request', 'args must be an object')
      const result = await deps.callRemoteRaw(hostId, endpoint, args, signal)
      if (result.ok && CACHE_INVALIDATING_ENDPOINTS.has(endpoint)) deps.invalidateAggregate()
      return result
    }

    async function openStream(endpoint: string, args: object, signal?: AbortSignal): Promise<StatusStream> {
      if (!isAllowedStreamEndpoint(endpoint)) throw new HubError('bad-request', 'endpoint is not allowed')
      if (endpoint === REMOTE_EVENT_STREAM_ENDPOINT) throw new HubError('bad-request', 'use openEvents for $events')
      if (!isRecord(args)) throw new HubError('bad-request', 'args must be an object')
      return deps.openRemoteStreamRaw(hostId, endpoint, args, signal)
    }

    async function openEvents(connectionId: string, signal?: AbortSignal): Promise<StatusStream> {
      const normalized = normalizeConnectionId(connectionId)
      if (normalized === null) throw new HubError('bad-request', 'invalid connectionId')
      return deps.openRemoteEvents(hostId, normalized, signal)
    }

    async function eventsResult(connectionId: string, args: object, signal?: AbortSignal): Promise<unknown> {
      const normalized = normalizeConnectionId(connectionId)
      if (normalized === null) throw new HubError('bad-request', 'invalid connectionId')
      if (!isRecord(args)) throw new HubError('bad-request', 'args must be an object')
      const result = await deps.callRemoteEventsResult(hostId, normalized, args, signal)
      if (!result.ok) {
        const error = result.error
        const detail = [error.code, error.message].filter(value => value !== '').join(': ') || 'remote call failed'
        throw new HostError('remote-error', detail, { remote: error })
      }
      return result.value
    }

    async function upload(sessionId: string, query: UploadQuery, body: Request): Promise<Response> {
      const normalizedSession = normalizeSessionId(sessionId)
      if (normalizedSession === null) throw new HubError('bad-request', 'invalid sessionId')
      if (!isRecord(query)) throw new HubError('bad-request', 'invalid upload query')
      const rawName = query.name
      let name: string | null = null
      if (rawName !== null && rawName !== undefined) {
        if (typeof rawName !== 'string') throw new HubError('bad-request', 'invalid upload name')
        name = normalizeUploadParam(rawName, MAX_UPLOAD_NAME_LENGTH)
        if (name === null) throw new HubError('bad-request', 'invalid upload name')
      }
      const rawMediaType = query.mediaType
      let mediaType: string | null = null
      if (rawMediaType !== null && rawMediaType !== undefined) {
        if (typeof rawMediaType !== 'string') throw new HubError('bad-request', 'invalid upload mediaType')
        mediaType = normalizeUploadParam(rawMediaType, MAX_UPLOAD_MEDIA_TYPE_LENGTH)
        if (mediaType === null) throw new HubError('bad-request', 'invalid upload mediaType')
      }
      if (!(body instanceof Request)) throw new HubError('bad-request', 'invalid upload body')
      return deps.upload(hostId, normalizedSession, { name, mediaType }, body)
    }

    return {
      listSessions: signal => deps.listSessions(hostId, signal),
      call,
      openStream,
      openEvents,
      eventsResult,
      upload,
    }
  }

  return {
    hosts: () => deps.hostViews(),
    refreshHosts: () => deps.refreshHosts(),
    invalidateAggregate: () => deps.invalidateAggregate(),
    onInvalidate: listener => deps.onInvalidate(listener),
    onSessionCompleted: listener => deps.onSessionCompleted(listener),
    remote: hostId => deps.findHost(hostId) === undefined ? null : createRemote(hostId),
    hasEventConnection: (hostId, connectionId) => deps.hasEventConnection(hostId, connectionId),
    hostFingerprint: (hostId) => {
      const host = deps.findHost(hostId)
      if (host === undefined) return null
      return createHash('sha256').update(`${host.url}\u0000${host.dshToken}`).digest('hex')
    },
  }
}
