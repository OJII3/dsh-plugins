import type { HostView, UploadQuery } from './contracts.js'
import type { RemoteRpcResult } from './errors.js'

/** One remote Session completion observed by the hub monitor. */
export interface SessionCompletion {
  hostId: string
  sessionId: string
  completedTurn: number
  failed: boolean
}

export interface StatusStream {
  on(event: 'item' | 'error' | 'end' | 'close', handler: (value?: unknown) => void): void
  cancel(): void
  sendItem?(value: unknown): void
  sendEnd?(): void
}

export interface MultiHostRemote {
  listSessions(signal?: AbortSignal): Promise<unknown[]>
  call(endpoint: string, args: object, signal?: AbortSignal): Promise<RemoteRpcResult>
  openStream(endpoint: string, args: object, signal?: AbortSignal): Promise<StatusStream>
  openEvents(connectionId: string, signal?: AbortSignal): Promise<StatusStream>
  eventsResult(connectionId: string, args: object, signal?: AbortSignal): Promise<unknown>
  upload(sessionId: string, query: UploadQuery, body: Request): Promise<Response>
}

export interface MultiHostHub {
  hosts(): HostView[]
  refreshHosts(): Promise<void>
  invalidateAggregate(): void
  onInvalidate(listener: () => void): () => void
  onSessionCompleted(listener: (completion: SessionCompletion) => void): () => void
  remote(hostId: string): MultiHostRemote | null
  hasEventConnection(hostId: string, connectionId: string): boolean
}
