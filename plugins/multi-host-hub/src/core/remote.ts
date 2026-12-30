import type { SessionFollowRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { UploadQuery } from '../protocol/contracts.js'
import { FILE_UPLOAD_PATH, REMOTE_EVENT_RESULT_ENDPOINT, REMOTE_EVENT_STREAM_ENDPOINT, REMOTE_EVENT_STREAM_PAYLOAD } from '../protocol/wire.js'
import {
  authorizationHeaders,
  connectApi,
  followStream,
  isAccessChallengeParts,
  joinUrl,
  listSessions as listRemoteSessions,
  rpcCall,
} from '../remote.js'
import { HostError, HubError, toHostError } from '../protocol/errors.js'
import type { RemoteRpcResult } from '../protocol/errors.js'
import type { StatusStream } from '../protocol/service.js'
import type { EventConnection, HostEntry, Monitor } from './types.js'

export interface RemoteDeps {
  fetchImpl: typeof fetch
  now: () => number
  authFor: (host: HostEntry, signal: AbortSignal | undefined, forceAccess?: boolean) => Promise<{ dshToken: string; accessToken: string }>
  findHost: (id: string) => HostEntry | undefined
  refreshHosts: () => Promise<void>
  getMonitor: (id: string) => Monitor | undefined
}

export interface RemoteModule {
  sessionsFor(monitor: Monitor, signal: AbortSignal): Promise<unknown[]>
  listSessions(hostId: string, signal?: AbortSignal): Promise<unknown[]>
  callRemoteRaw(hostId: string, endpoint: string, args: object, signal: AbortSignal | undefined): Promise<RemoteRpcResult>
  callRemote(hostId: string, endpoint: string, args: object, signal: AbortSignal | undefined): Promise<unknown>
  openRemoteStreamRaw(hostId: string, endpoint: string, args: object, signal: AbortSignal | undefined, interactions?: 'none' | 'answer'): Promise<StatusStream>
  openRemoteFollow(hostId: string, sessionId: string, signal: AbortSignal | undefined): Promise<StatusStream>
  openRemoteEvents(hostId: string, connectionId: string, signal: AbortSignal | undefined): Promise<StatusStream>
  callRemoteEventsResult(hostId: string, connectionId: string, args: object, signal: AbortSignal | undefined): Promise<RemoteRpcResult>
  hasEventConnection(hostId: string, connectionId: string): boolean
  upload(hostId: string, sessionId: string, query: UploadQuery, request: Request): Promise<Response>
  dispose(): void
}

export function createRemote(deps: RemoteDeps): RemoteModule {
  const { fetchImpl, now } = deps
  const eventConnections = new Map<string, EventConnection>()
  const eventOpenGenerations = new Map<string, number>()

  async function resolveHost(hostId: string): Promise<HostEntry> {
    const current = deps.findHost(hostId)
    if (current !== undefined) return current
    await deps.refreshHosts()
    const refreshed = deps.findHost(hostId)
    if (refreshed === undefined) throw new HubError('not-found')
    return refreshed
  }

  async function cookieFor(monitor: Monitor, auth: { dshToken: string; accessToken: string }, signal: AbortSignal | undefined): Promise<string> {
    const current = monitor.httpCookie
    if (current !== null && current.expiresAt - 60000 > now()) return current.cookie
    if (monitor.cookiePromise !== null) return monitor.cookiePromise
    const pending = (async () => {
      const connection = await connectApi(monitor.host.url, auth, signal, fetchImpl)
      monitor.httpCookie = connection
      return connection.cookie
    })()
    monitor.cookiePromise = pending
    try {
      return await pending
    } finally {
      if (monitor.cookiePromise === pending) monitor.cookiePromise = null
    }
  }

  async function sessionsFor(monitor: Monitor, signal: AbortSignal): Promise<unknown[]> {
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const auth = await deps.authFor(monitor.host, signal, forceAccess)
        forceAccess = false
        const cookie = await cookieFor(monitor, auth, signal)
        try {
          return await listRemoteSessions(monitor.host.url, auth, cookie, signal, fetchImpl)
        } catch (error) {
          const failure = toHostError(error)
          if (failure.accessRefresh && attempt < 2) {
            forceAccess = true
            continue
          }
          if (failure.refresh && attempt < 2) {
            monitor.httpCookie = null
            continue
          }
          throw failure
        }
      } catch (error) {
        const failure = toHostError(error)
        if (failure.accessRefresh && attempt < 2) {
          forceAccess = true
          continue
        }
        throw failure
      }
    }
    throw new HostError('auth-failed', '')
  }

  async function listSessions(hostId: string, signal?: AbortSignal): Promise<unknown[]> {
    const host = await resolveHost(hostId)
    const monitor = deps.getMonitor(hostId)
    if (monitor === undefined) throw new HostError('unreachable', 'monitor unavailable')
    const combined = signal === undefined ? monitor.abort : AbortSignal.any([monitor.abort, signal])
    return sessionsFor(monitor, combined)
  }

  async function callRemoteRaw(hostId: string, endpoint: string, args: object, signal: AbortSignal | undefined): Promise<RemoteRpcResult> {
    const host = await resolveHost(hostId)
    const monitor = deps.getMonitor(hostId)
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const auth = await deps.authFor(host, signal, forceAccess)
        forceAccess = false
        const cookie = monitor !== undefined
          ? await cookieFor(monitor, auth, signal)
          : (await connectApi(host.url, auth, signal, fetchImpl)).cookie
        try {
          return await rpcCall(host.url, auth, cookie, endpoint, args, signal, fetchImpl)
        } catch (error) {
          const failure = toHostError(error)
          if (failure.accessRefresh && attempt < 2) {
            forceAccess = true
            continue
          }
          if (failure.refresh && attempt < 2) {
            if (monitor !== undefined) monitor.httpCookie = null
            continue
          }
          throw failure
        }
      } catch (error) {
        const failure = toHostError(error)
        if (failure.accessRefresh && attempt < 2) {
          forceAccess = true
          continue
        }
        throw failure
      }
    }
    throw new HostError('auth-failed', '')
  }

  async function callRemote(hostId: string, endpoint: string, args: object, signal: AbortSignal | undefined): Promise<unknown> {
    const result = await callRemoteRaw(hostId, endpoint, args, signal)
    if (!result.ok) {
      const detail = [result.error.code, result.error.message].filter(value => value !== '').join(': ') || 'remote call failed'
      throw new HostError('remote-error', detail)
    }
    return result.value
  }

  async function openRemoteStreamRaw(
    hostId: string,
    endpoint: string,
    args: object,
    signal: AbortSignal | undefined,
    interactions: 'none' | 'answer' = 'none',
  ): Promise<StatusStream> {
    const host = await resolveHost(hostId)
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const auth = await deps.authFor(host, signal, forceAccess)
        forceAccess = false
        const connection = await connectApi(host.url, auth, signal, fetchImpl, interactions)
        return await followStream(host.url, auth, connection.cookie, endpoint, args, signal)
      } catch (error) {
        const failure = toHostError(error)
        if ((failure.accessRefresh || failure.refresh) && attempt < 2) {
          if (failure.accessRefresh) forceAccess = true
          continue
        }
        throw failure
      }
    }
    throw new HostError('auth-failed', '')
  }

  async function openRemoteFollow(hostId: string, sessionId: string, signal: AbortSignal | undefined): Promise<StatusStream> {
    const request: SessionFollowRequest = {
      address: { kind: 'session', sessionId: sessionId as SessionId },
      activate: true,
      assistantStream: true,
    }
    return openRemoteStreamRaw(hostId, 'session/follow', { request }, signal)
  }

  async function openRemoteEvents(hostId: string, connectionId: string, signal: AbortSignal | undefined): Promise<StatusStream> {
    const key = `${hostId}:${connectionId}`
    const generation = (eventOpenGenerations.get(key) ?? 0) + 1
    eventOpenGenerations.set(key, generation)
    const existing = eventConnections.get(key)
    if (existing !== undefined) {
      eventConnections.delete(key)
      try { existing.stream.cancel() } catch { /* already closed */ }
    }
    const host = await resolveHost(hostId)
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const auth = await deps.authFor(host, signal, forceAccess)
        forceAccess = false
        const connection = await connectApi(host.url, auth, signal, fetchImpl, 'answer')
        const stream = await followStream(
          host.url,
          auth,
          connection.cookie,
          REMOTE_EVENT_STREAM_ENDPOINT,
          REMOTE_EVENT_STREAM_PAYLOAD.args,
          signal,
        )
        if (eventOpenGenerations.get(key) !== generation) {
          try { stream.cancel() } catch { /* already closed */ }
          throw new HubError('events-unavailable', 'events connection was superseded')
        }
        const previous = eventConnections.get(key)
        if (previous !== undefined) {
          eventConnections.delete(key)
          try { previous.stream.cancel() } catch { /* already closed */ }
        }
        const entry: EventConnection = { hostId, connectionId, cookie: connection.cookie, stream }
        eventConnections.set(key, entry)
        let cleaned = false
        const cleanup = (): void => {
          if (cleaned) return
          cleaned = true
          if (eventConnections.get(key) === entry) eventConnections.delete(key)
          // Defer cancellation so the transport stream handler can still read this frame.
          queueMicrotask(() => {
            try { stream.cancel() } catch { /* already closed */ }
          })
        }
        stream.on('end', cleanup)
        stream.on('close', cleanup)
        stream.on('error', cleanup)
        return stream
      } catch (error) {
        if (error instanceof HubError) throw error
        const failure = toHostError(error)
        if ((failure.accessRefresh || failure.refresh) && attempt < 2) {
          if (failure.accessRefresh) forceAccess = true
          continue
        }
        throw failure
      }
    }
    throw new HostError('auth-failed', '')
  }

  async function callRemoteEventsResult(
    hostId: string,
    connectionId: string,
    args: object,
    signal: AbortSignal | undefined,
  ): Promise<RemoteRpcResult> {
    const connection = eventConnections.get(`${hostId}:${connectionId}`)
    if (connection === undefined) throw new HubError('events-unavailable', 'events connection is not open')
    const host = await resolveHost(hostId)
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const auth = await deps.authFor(host, signal, forceAccess)
        forceAccess = false
        try {
          return await rpcCall(host.url, auth, connection.cookie, REMOTE_EVENT_RESULT_ENDPOINT, args, signal, fetchImpl)
        } catch (error) {
          const failure = toHostError(error)
          if (failure.accessRefresh && attempt < 2) {
            forceAccess = true
            continue
          }
          throw failure
        }
      } catch (error) {
        const failure = toHostError(error)
        if (failure.accessRefresh && attempt < 2) {
          forceAccess = true
          continue
        }
        throw failure
      }
    }
    throw new HostError('auth-failed', '')
  }

  function hasEventConnection(hostId: string, connectionId: string): boolean {
    return eventConnections.has(`${hostId}:${connectionId}`)
  }

  async function upload(hostId: string, sessionId: string, query: UploadQuery, request: Request): Promise<Response> {
    const host = await resolveHost(hostId)
    const monitor = deps.getMonitor(hostId)
    const signal = request.signal
    // The upload body is streamed and never buffered, so an auth retry can only replay a bodyless request.
    const bodyReplayable = request.body === null
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let auth: { dshToken: string; accessToken: string }
      let cookie: string
      try {
        auth = await deps.authFor(host, signal, forceAccess)
        forceAccess = false
        cookie = monitor !== undefined
          ? await cookieFor(monitor, auth, signal)
          : (await connectApi(host.url, auth, signal, fetchImpl)).cookie
      } catch (error) {
        const failure = toHostError(error)
        if ((failure.accessRefresh || failure.refresh) && attempt < 2) {
          if (failure.accessRefresh) forceAccess = true
          if (failure.refresh && monitor !== undefined) monitor.httpCookie = null
          continue
        }
        throw failure
      }
      const target = new URL(joinUrl(host.url, FILE_UPLOAD_PATH.replace(/^\/+/, '')))
      target.searchParams.set('sessionId', sessionId)
      if (query.name !== null) target.searchParams.set('name', query.name)
      if (query.mediaType !== null) target.searchParams.set('mediaType', query.mediaType)
      const headers: Record<string, string> = {
        cookie,
        ...authorizationHeaders(auth),
      }
      const contentType = request.headers.get('content-type')
      if (contentType !== null) headers['content-type'] = contentType
      const init: RequestInit & { duplex?: 'half' } = {
        method: 'POST',
        redirect: 'manual',
        headers,
        signal,
      }
      if (request.body !== null) {
        init.body = request.body
        init.duplex = 'half'
      }
      let response: Response
      try {
        response = await fetchImpl(target, init)
      } catch (error) {
        throw toHostError(error)
      }
      if (isAccessChallengeParts(response.status, header => response.headers.get(header) ?? undefined)) {
        try { await response.body?.cancel() } catch { /* nothing left to read */ }
        if (bodyReplayable && attempt < 2) {
          forceAccess = true
          continue
        }
        const suffix = bodyReplayable ? '' : ' (streaming upload body cannot be replayed)'
        throw new HostError('access-required', `HTTP ${response.status}${suffix}`)
      }
      if (response.status === 401) {
        try { await response.body?.cancel() } catch { /* nothing left to read */ }
        if (monitor !== undefined) monitor.httpCookie = null
        if (bodyReplayable && attempt < 2) continue
        const suffix = bodyReplayable ? '' : ' (streaming upload body cannot be replayed)'
        throw new HostError('auth-failed', `HTTP 401${suffix}`)
      }
      const responseHeaders = new Headers(response.headers)
      responseHeaders.delete('set-cookie')
      responseHeaders.delete('content-encoding')
      responseHeaders.delete('content-length')
      responseHeaders.delete('transfer-encoding')
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
      })
    }
    throw new HostError('auth-failed', '')
  }

  function dispose(): void {
    for (const connection of [...eventConnections.values()]) {
      try { connection.stream.cancel() } catch { /* already closed */ }
    }
    eventConnections.clear()
    eventOpenGenerations.clear()
  }

  return {
    sessionsFor,
    listSessions,
    callRemoteRaw,
    callRemote,
    openRemoteStreamRaw,
    openRemoteFollow,
    openRemoteEvents,
    callRemoteEventsResult,
    hasEventConnection,
    upload,
    dispose,
  }
}
