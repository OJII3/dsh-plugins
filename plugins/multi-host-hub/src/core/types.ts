import type { SessionReadState } from '@deepseek-ai/dsh-client-ui-session-status/types'
import type { ApiCookie, HostError, StatusStream } from '../remote.js'
import type { HostNotificationState } from '../protocol/contracts.js'
import type { MultiHostHub } from './service.js'
export type { SessionCompletion } from '../protocol/service.js'

export type {
  AggregateBody,
  HostErrorView,
  HostNotificationState,
  HostView,
  NormalizedSession,
  NotificationItem,
  TransportSessionsBody,
  TransportSessionsHost,
  VisibleSession,
} from '../protocol/contracts.js'

export type Locale = 'en' | 'ja' | 'zh'

export interface CredentialsService {
  listRecords(): Promise<{ key?: unknown }[]>
  readRecord(key: string): Promise<any>
  modifyRecord(key: string, mutate: (current: any) => unknown): Promise<unknown>
  deleteRecord(key: string): Promise<unknown>
}

export interface Logger {
  warn: (...args: unknown[]) => void
}

export interface HostEntry {
  id: string
  name: string
  url: string
  dshToken: string
}

export interface OAuthState {
  clientId: string
  tokenEndpoint: string
  resource: string
  redirectUri: string
  accessToken: string
  refreshToken: string
  expiresAt: number
  refreshing: Promise<string> | null
}

export interface OAuthFlow {
  hostId: string
  verifier: string
  clientId: string
  tokenEndpoint: string
  resource: string
  redirectUri: string
  locale: Locale
  createdAt: number
}

export type ReadState = SessionReadState

export interface Monitor {
  host: HostEntry
  abort: AbortSignal
  controller: AbortController
  stopped: boolean
  httpCookie: ApiCookie | null
  cookiePromise: Promise<string> | null
  records: Map<string, ReadState>
  notifications: HostNotificationState
  notificationsError: HostError | null
  stream: StatusStream | null
  forceAccess: boolean
  stop: () => void
}

export interface EventConnection {
  hostId: string
  connectionId: string
  cookie: string
  stream: StatusStream
}

export interface StoredPayload {
  name: unknown
  url: unknown
  dshToken: unknown
  token: unknown
  oauth: unknown
  oauthPending: unknown
}

export interface CallbackText {
  okTitle: string
  okBody: string
  errorTitle: string
  errorBody: string
  reasons: Record<string, string>
}

export interface CallbackResult {
  ok: boolean
  locale: Locale
  hostId?: string | null
  hostName?: string | null
  code?: string
  detail?: string
}

export interface OAuthCallbackParams {
  state: string
  code: string
  error: string
  errorDescription: string
}

export interface CreateHubDeps {
  credentials: CredentialsService
  logger?: Logger
  fetchImpl?: typeof fetch
  now?: () => number
}

export interface HubRuntime {
  start(): Promise<void>
  dispose(): void
  refreshHosts(): Promise<void>
  invalidateAggregate(): void
  service: MultiHostHub
  handleHosts(request: Request): Promise<Response>
  handleAggregate(): Promise<Response>
  handleOAuthCallback(request: Request): Promise<Response>
  handleSession(request: Request): Promise<Response>
  handleSessionFollow(request: Request): Promise<Response>
  handleWorkspace(request: Request): Promise<Response>
}
