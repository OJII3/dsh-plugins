import { REMOTE_EVENT_RESULT_ENDPOINT, REMOTE_EVENT_STREAM_ENDPOINT } from './wire.js'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/types'
import type { RemoteRpcResult } from './errors.js'

export const TRANSPORT_RPC_PREFIXES = [
  'session/',
  'sessionStatus/',
  'commands/',
  'userQuestions/',
  'skills/',
  'fileReferences/',
  'workspaceFiles/',
  'officePreview/',
  'agentPresets/',
  'goals/',
  'actionCards/',
  'worktreeUi/',
  'sessionReferenceResolver/',
  'fileUploads/',
  'workspace/',
  'terminal/',
  'subagents/',
  'job/',
  'sessionAutoResume/',
  'toolResults/',
  'messageFeedback/',
  'sessionFeedback/',
  'forgePanel/',
] as const

export const TRANSPORT_STREAM_PREFIXES = [
  'session/',
  'sessionStatus/',
  'userQuestions/',
  'workspaceFiles/',
  'officePreview/',
  'worktreeUi/',
  'workspace/',
  'terminal/',
  'job/',
  'toolResults/',
  'sessionAutoResume/',
  'subagents/',
  'forgePanel/',
] as const

function validTransportEndpoint(endpoint: string): boolean {
  if (endpoint === '' || endpoint.length > 200) return false
  if (/[\s\u0000-\u001f\u007f?#\\]/.test(endpoint)) return false
  const segments = endpoint.split('/')
  return segments.every(segment => segment !== '' && segment !== '.' && segment !== '..' && /^[A-Za-z0-9_$.-]+$/.test(segment))
}

export function isAllowedRpcEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string') return false
  if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT) return true
  return TRANSPORT_RPC_PREFIXES.some(prefix => endpoint.startsWith(prefix)) && validTransportEndpoint(endpoint)
}

export function isAllowedStreamEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string') return false
  if (endpoint === REMOTE_EVENT_STREAM_ENDPOINT) return true
  return TRANSPORT_STREAM_PREFIXES.some(prefix => endpoint.startsWith(prefix)) && validTransportEndpoint(endpoint)
}

export interface UploadQuery {
  name: string | null
  mediaType: string | null
}

export const MAX_UPLOAD_NAME_LENGTH = 512
export const MAX_UPLOAD_MEDIA_TYPE_LENGTH = 128

/** Validate one optional upload query parameter; `null` when unusable. */
export function normalizeUploadParam(raw: string, maxLength: number): string | null {
  if (raw === '' || raw.length > maxLength || /[\u0000-\u001f\u007f]/.test(raw)) return null
  return raw
}

export const AGGREGATE_CACHE_MS = 1500

export const CACHE_INVALIDATING_ENDPOINTS: ReadonlySet<string> = new Set([
  'session/prompt',
  'session/cancel',
  'session/updateQueue',
  'session/resumeQueue',
  'sessionStatus/mark',
])

export const ERROR_CODES = {
  badRequest: 'bad-request',
  notFound: 'not-found',
  tooLarge: 'too-large',
  storage: 'storage',
  unreachable: 'unreachable',
  timeout: 'timeout',
  notConnected: 'not-connected',
  remoteError: 'remote-error',
  eventsUnavailable: 'events/unavailable',
  accessRequired: 'access-required',
  authFailed: 'auth-failed',
  forbidden: 'forbidden',
  http: 'http',
  protocol: 'protocol',
  invalidName: 'invalid-name',
  invalidUrl: 'invalid-url',
  invalidId: 'invalid-id',
  invalidOrigin: 'invalid-origin',
  invalidDshToken: 'invalid-dsh-token',
  invalidToken: 'invalid-token',
  authUrlMismatch: 'auth-url-mismatch',
  oauthUnavailable: 'oauth-unavailable',
  oauthExpired: 'oauth-expired',
  oauthDenied: 'oauth-denied',
  oauthRegistrationFailed: 'oauth-registration-failed',
  oauthTokenFailed: 'oauth-token-failed',
  oauthPopupBlocked: 'oauth-popup-blocked',
} as const

export interface OAuthView {
  connected: boolean
  expiresAt: number | null
}

export interface HostListItem {
  id: string
  name: string
  url: string
  oauth: OAuthView
}

export interface HostsResponseBody {
  hosts: HostListItem[]
}

export interface SaveHostBody {
  action: 'save'
  id?: unknown
  name?: unknown
  url?: unknown
  dshToken?: unknown
  token?: unknown
}

export interface DeleteHostBody {
  action: 'delete'
  id?: unknown
}

export interface OAuthStartBody {
  action: 'oauth-start'
  id?: unknown
  origin?: unknown
  locale?: unknown
}

export type HostsRequestBody = SaveHostBody | DeleteHostBody | OAuthStartBody

export interface SaveHostResponseBody {
  ok: true
  host: { id: string; name: string; url: string }
}

export interface OAuthStartResponseBody {
  ok: true
  authorizeUrl: string
  redirectUri: string
}

export interface OkResponseBody {
  ok: true
}

export interface ErrorResponseBody {
  ok: false
  error: { code: string; detail: string }
}

export interface SessionActionBody {
  hostId: string
  sessionId: string
  action: 'prompt' | 'cancel' | 'markRead'
  text?: string
  mode?: 'queue' | 'steer'
}

export type HostNotificationState = 'pending' | 'ok' | 'error'

export interface HostErrorView {
  code: string
  detail: string
}

export interface HostView {
  id: string
  name: string
  url: string
  status: 'ok' | 'error'
  error: HostErrorView | null
  notifications: HostNotificationState
  notificationsError: HostErrorView | null
}

export interface NormalizedSession {
  hostId: string
  sessionId: SessionSummary['sessionId']
  title: string | null
  cwd: string | null
  updatedAt: SessionSummary['updatedAt']
  running: SessionSummary['running']
  blank: SessionSummary['blank']
  origin: SessionSummary['origin'] | null
  unread: boolean
  failed: boolean
}

export interface VisibleSession extends NormalizedSession {
  hostName: string
  hostUrl: string
}

export interface NotificationItem {
  hostId: string
  hostName: string
  hostUrl: string
  sessionId: string
  title: string | null
  kind: 'failed' | 'completed'
  completedTurn: number
  updatedAt: number
}

export interface AggregateBody {
  fetchedAt: number
  hosts: HostView[]
  sessions: VisibleSession[]
  notifications: NotificationItem[]
}

export interface TransportSessionsHost {
  id: string
  name: string
  items: unknown[]
  error: { code: string; detail: string } | null
  stale?: boolean
}

export interface TransportSessionsBody {
  hosts: TransportSessionsHost[]
}

export interface TransportRpcBody {
  hostId: string
  endpoint: string
  args: Record<string, unknown>
  connectionId?: string
}

export interface TransportStreamBody {
  hostId: string
  endpoint: string
  args: Record<string, unknown>
  connectionId?: string
}

export interface TransportStreamItemBody {
  hostId: string
  connectionId: string
  value: unknown
}

export interface TransportStreamEndBody {
  hostId: string
  connectionId: string
}

export interface TransportErrorFrame {
  code: string
  message: string
  details: Record<string, unknown>
}

export interface TransportRpcSuccessBody {
  ok: true
  value: unknown
}

export interface TransportRpcErrorBody {
  ok: false
  error: TransportErrorFrame
}

export type TransportRpcResponseBody = TransportRpcSuccessBody | TransportRpcErrorBody

export type TransportStreamFrame =
  | { type: 'item'; value: unknown }
  | { type: 'end' }
  | { type: 'error'; error: TransportErrorFrame }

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
  hostFingerprint(hostId: string): string | null
}
