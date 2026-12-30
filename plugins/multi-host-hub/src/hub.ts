/**
 * Host-side multi-host hub: persists host entries in the credentials store,
 * keeps one notification stream per host, authenticates to hosts behind
 * Cloudflare Access through Managed OAuth, and aggregates Session lists and
 * unread read-state notifications for the browse page.
 */
import { randomUUID } from 'node:crypto'
import type { SessionFollowRequest, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionReadState } from '@deepseek-ai/dsh-client-ui-session-status/types'
import type { ApiCookie, RemoteRpcResult, StatusStream } from './remote.js'
import {
  HostError,
  authorizationHeaders,
  connectApi,
  followStream,
  followSessionStatus,
  isAccessChallengeParts,
  joinUrl,
  listSessions,
  normalizeBaseUrl,
  normalizeDshToken,
  parseAuthToken,
  parseDshAuthInput,
  rpcCall,
  toHostError,
} from './remote.js'
import {
  OAuthError,
  buildAuthorizeUrl,
  discoverOAuth,
  exchangeOAuthCode,
  generatePkce,
  generateState,
  refreshOAuthToken,
  registerOAuthClient,
} from './oauth.js'
import type { OAuthMetadata, TokenSet } from './oauth.js'

// The Host build is unbundled, so wire constants stay literal here. Their
// official literal types still make `bun check` fail when DSH changes a value.
type GatewayStreamProtocol = typeof import('@deepseek-ai/dsh-api-gateway/stream-protocol')
type FileUploadProtocol = typeof import('@deepseek-ai/dsh-client-file-upload/src/protocol.ts')
const REMOTE_EVENT_STREAM_ENDPOINT: GatewayStreamProtocol['REMOTE_EVENT_STREAM_ENDPOINT'] = '$events'
const REMOTE_EVENT_RESULT_ENDPOINT: GatewayStreamProtocol['REMOTE_EVENT_RESULT_ENDPOINT'] = '$events/result'
const REMOTE_EVENT_STREAM_PAYLOAD: GatewayStreamProtocol['REMOTE_EVENT_STREAM_PAYLOAD'] = { args: {} }
const FILE_UPLOAD_PATH: FileUploadProtocol['FILE_UPLOAD_PATH'] = '/api/session/uploadFileBinary'

/** Credential-record scope owned by this plugin. */
export const SCOPE = 'multi-host-hub'

type Locale = 'en' | 'ja' | 'zh'

export interface CredentialsService {
  listRecords(): Promise<{ key?: unknown }[]>
  readRecord(key: string): Promise<any>
  modifyRecord(key: string, mutate: (current: any) => unknown): Promise<unknown>
  deleteRecord(key: string): Promise<unknown>
}

interface Logger {
  warn: (...args: unknown[]) => void
}

interface HostEntry {
  id: string
  name: string
  url: string
  dshToken: string
}

interface OAuthState {
  clientId: string
  tokenEndpoint: string
  resource: string
  redirectUri: string
  accessToken: string
  refreshToken: string
  expiresAt: number
  refreshing: Promise<string> | null
}

interface OAuthFlow {
  hostId: string
  verifier: string
  clientId: string
  tokenEndpoint: string
  resource: string
  redirectUri: string
  locale: Locale
  createdAt: number
}

type ReadState = SessionReadState

interface Monitor {
  host: HostEntry
  abort: AbortSignal
  controller: AbortController
  stopped: boolean
  httpCookie: ApiCookie | null
  cookiePromise: Promise<string> | null
  records: Map<string, ReadState>
  notifications: 'pending' | 'ok' | 'error'
  notificationsError: HostError | null
  stream: StatusStream | null
  forceAccess: boolean
  stop: () => void
}

interface EventConnection {
  hostId: string
  connectionId: string
  cookie: string
  stream: StatusStream
}

interface TransportStreamConnection {
  hostId: string
  connectionId: string
  stream: StatusStream
}

interface StoredPayload {
  name: unknown
  url: unknown
  dshToken: unknown
  token: unknown
  oauth: unknown
  oauthPending: unknown
}

interface NormalizedSession {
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

interface VisibleSession extends NormalizedSession {
  hostName: string
  hostUrl: string
}

interface NotificationItem {
  hostId: string
  hostName: string
  hostUrl: string
  sessionId: string
  title: string | null
  kind: 'failed' | 'completed'
  completedTurn: number
  updatedAt: number
}

interface HostView {
  id: string
  name: string
  url: string
  status: 'ok' | 'error'
  error: { code: string; detail: string } | null
  notifications: Monitor['notifications']
  notificationsError: { code: string; detail: string } | null
}

interface AggregateBody {
  fetchedAt: number
  hosts: HostView[]
  sessions: VisibleSession[]
  notifications: NotificationItem[]
}

interface TransportSessionsHost {
  id: string
  name: string
  items: unknown[]
  error: { code: string; detail: string } | null
}

interface TransportSessionsBody {
  hosts: TransportSessionsHost[]
}

interface CallbackText {
  okTitle: string
  okBody: string
  errorTitle: string
  errorBody: string
  reasons: Record<string, string>
}

interface CallbackResult {
  ok: boolean
  locale: Locale
  hostId?: string | null
  hostName?: string | null
  code?: string
  detail?: string
}

interface OAuthCallbackParams {
  state: string
  code: string
  error: string
  errorDescription: string
}

interface CreateHubDeps {
  credentials: CredentialsService
  logger?: Logger
  fetchImpl?: typeof fetch
  now?: () => number
  transportSessionsTimeoutMs?: number
  transportSessionsMaxPerHost?: number
}

export interface HubRuntime {
  start(): Promise<void>
  dispose(): void
  refreshHosts(): Promise<void>
  invalidateAggregate(): void
  handleHosts(request: Request): Promise<Response>
  handleAggregate(): Promise<Response>
  handleOAuthCallback(request: Request): Promise<Response>
  handleSession(request: Request): Promise<Response>
  handleSessionFollow(request: Request): Promise<Response>
  handleTransportSessions(request?: Request): Promise<Response>
  handleTransportRpc(request: Request): Promise<Response>
  handleTransportStream(request: Request): Promise<Response>
  handleTransportStreamItem(request: Request): Promise<Response>
  handleTransportStreamEnd(request: Request): Promise<Response>
  handleTransportUpload(request: Request): Promise<Response>
}

const MAX_OUTPUT_SESSIONS = 500
const MAX_READ_RECORDS = 2000
const AGGREGATE_CACHE_MS = 1500
const MAX_REQUEST_BYTES = 16384
const MAX_SESSION_REQUEST_BYTES = 256 * 1024
const MAX_TRANSPORT_RPC_BYTES = 1024 * 1024
const MAX_TRANSPORT_STREAM_BYTES = 256 * 1024
const MAX_TRANSPORT_STREAM_ITEM_BYTES = 256 * 1024
const MAX_UPLOAD_NAME_LENGTH = 512
const MAX_UPLOAD_MEDIA_TYPE_LENGTH = 128
const MAX_PROMPT_LENGTH = 100000
const MAX_FOLLOW_PENDING_FRAMES = 1000
const MAX_TRANSPORT_PENDING_FRAMES = 1000
const READ_THROUGH_TURN = 2147483647
const OAUTH_FLOW_TTL_MS = 10 * 60 * 1000
const OAUTH_REFRESH_MARGIN_MS = 60 * 1000
const MAX_PENDING_FLOWS = 50
const OAUTH_CALLBACK_PATH = '/api/multi-host-hub/oauth/callback'
const TRANSPORT_RPC_PREFIXES = [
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
]
const TRANSPORT_STREAM_PREFIXES = [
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
]

/** Localized failure carrying a stable code for host mutations and requests. */
export class HubError extends Error {
  code: string
  detail: string

  constructor(code: string, detail = '') {
    super(detail === '' ? code : `${code}: ${detail}`)
    this.name = 'HubError'
    this.code = code
    this.detail = detail
  }
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  if (name === '' || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) return null
  return name
}

function normalizeOrigin(raw: unknown): { value: string } | { error: 'origin' } {
  if (typeof raw !== 'string') return { error: 'origin' }
  const text = raw.trim()
  if (text === '' || text.length > 512) return { error: 'origin' }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { error: 'origin' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'origin' }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return { error: 'origin' }
  if (url.pathname !== '/' && url.pathname !== '') return { error: 'origin' }
  return { value: url.origin }
}

function normalizeLocale(raw: unknown): Locale {
  if (typeof raw !== 'string') return 'en'
  const lower = raw.trim().toLowerCase()
  if (lower.startsWith('ja')) return 'ja'
  if (lower.startsWith('zh')) return 'zh'
  return 'en'
}

function normalizeHostId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (raw === '' || raw.length > 200 || /[\u0000-\u001f\u007f]/.test(raw)) return null
  return raw
}

function normalizeSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (raw === '' || raw.length > 256 || /[\u0000-\u001f\u007f]/.test(raw)) return null
  return raw
}

function normalizeConnectionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (raw === '' || raw.length > 200 || /[\u0000-\u001f\u007f]/.test(raw)) return null
  return raw
}

function normalizeUploadParam(raw: string, maxLength: number): string | null {
  if (raw === '' || raw.length > maxLength || /[\u0000-\u001f\u007f]/.test(raw)) return null
  return raw
}

function validTransportEndpoint(endpoint: string): boolean {
  if (endpoint === '' || endpoint.length > 200) return false
  if (/[\s\u0000-\u001f\u007f?#\\]/.test(endpoint)) return false
  const segments = endpoint.split('/')
  return segments.every(segment => segment !== '' && segment !== '.' && segment !== '..' && /^[A-Za-z0-9_$.-]+$/.test(segment))
}

function isAllowedRpcEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string') return false
  if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT) return true
  return TRANSPORT_RPC_PREFIXES.some(prefix => endpoint.startsWith(prefix)) && validTransportEndpoint(endpoint)
}

function isAllowedStreamEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string') return false
  if (endpoint === REMOTE_EVENT_STREAM_ENDPOINT) return true
  return TRANSPORT_STREAM_PREFIXES.some(prefix => endpoint.startsWith(prefix)) && validTransportEndpoint(endpoint)
}

function sessionFailureStatus(failure: HubError | HostError): number {
  if (failure instanceof HubError) {
    if (failure.code === 'not-found') return 404
    if (failure.code === 'too-large') return 413
    if (failure.code === 'storage') return 500
    return 400
  }
  if (failure.code === 'access-required' || failure.code === 'auth-failed') return 401
  if (failure.code === 'forbidden') return 403
  if (failure.code === 'timeout') return 504
  if (failure.code === 'not-found') return 404
  return 502
}

function readPayload(record: unknown): StoredPayload | null {
  if (!isRecord(record) || record.kind !== 'grant' || !isRecord(record.payload)) return null
  const { name, url, dshToken, token, oauth, oauthPending } = record.payload
  return { name, url, dshToken, token, oauth, oauthPending }
}

function readAuthFields(payload: { dshToken: unknown; token: unknown }): { dshToken: string; url?: string } | { error: 'token' } {
  if (typeof payload.dshToken === 'string') {
    const dsh = parseDshAuthInput(payload.dshToken)
    if (!('error' in dsh)) {
      return dsh.url === undefined ? { dshToken: dsh.dshToken } : { dshToken: dsh.dshToken, url: dsh.url }
    }
    if (!/^https?:\/\//i.test(payload.dshToken.trim())) {
      const legacy = normalizeDshToken(payload.dshToken)
      if (!('error' in legacy)) return { dshToken: legacy.value }
    }
    return { error: 'token' }
  }
  if (typeof payload.token === 'string') {
    const parsed = parseAuthToken(payload.token)
    if (!('error' in parsed)) return { dshToken: parsed.dshToken }
    const text = payload.token.trim()
    if (/^https?:\/\//i.test(text)) {
      const signIn = parseDshAuthInput(text)
      if (!('error' in signIn)) {
        return signIn.url === undefined ? { dshToken: signIn.dshToken } : { dshToken: signIn.dshToken, url: signIn.url }
      }
    }
    return { error: 'token' }
  }
  return { error: 'token' }
}

function resolveHostUrl(rawUrl: unknown, auth: { url?: string }): { value: string } | { error: 'url' } {
  if (auth.url !== undefined) return { value: auth.url }
  const stored = normalizeBaseUrl(rawUrl)
  if (!('error' in stored)) return stored
  if (typeof rawUrl === 'string') {
    const parsed = parseDshAuthInput(rawUrl)
    if (!('error' in parsed) && parsed.url !== undefined) return { value: parsed.url }
  }
  return { error: 'url' }
}

function normalizeOAuthFlow(raw: unknown, hostId: string): { state: string; flow: OAuthFlow } | null {
  if (!isRecord(raw)) return null
  const readString = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const state = readString(raw.state)
  const verifier = readString(raw.verifier)
  const clientId = readString(raw.clientId)
  const tokenEndpoint = readString(raw.tokenEndpoint)
  const resource = readString(raw.resource)
  const redirectUri = readString(raw.redirectUri)
  if (state === '' || verifier === '' || clientId === '' || tokenEndpoint === '' || resource === '' || redirectUri === '') return null
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return null
  return {
    state,
    flow: {
      hostId,
      verifier,
      clientId,
      tokenEndpoint,
      resource,
      redirectUri,
      locale: normalizeLocale(raw.locale),
      createdAt: raw.createdAt,
    },
  }
}

function normalizeOAuthState(raw: unknown): OAuthState | null {
  if (!isRecord(raw)) return null
  const clientId = typeof raw.clientId === 'string' ? raw.clientId.trim() : ''
  const tokenEndpoint = typeof raw.tokenEndpoint === 'string' ? raw.tokenEndpoint.trim() : ''
  const resource = typeof raw.resource === 'string' ? raw.resource.trim() : ''
  const redirectUri = typeof raw.redirectUri === 'string' ? raw.redirectUri.trim() : ''
  if (clientId === '' || tokenEndpoint === '' || resource === '' || redirectUri === '') return null
  const accessToken = typeof raw.accessToken === 'string' ? raw.accessToken : ''
  const refreshToken = typeof raw.refreshToken === 'string' ? raw.refreshToken : ''
  const expiresAt = typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt) ? raw.expiresAt : 0
  return { clientId, tokenEndpoint, resource, redirectUri, accessToken, refreshToken, expiresAt, refreshing: null }
}

function snapshotOAuth(state: OAuthState): Record<string, unknown> {
  return {
    clientId: state.clientId,
    tokenEndpoint: state.tokenEndpoint,
    resource: state.resource,
    redirectUri: state.redirectUri,
    accessToken: state.accessToken,
    refreshToken: state.refreshToken,
    expiresAt: state.expiresAt,
  }
}

function readSaveDshToken(input: Record<string, any>): { value: string | null; url?: string } | { error: 'invalid-dsh-token' | 'invalid-token' } {
  if (input.dshToken !== undefined) {
    if (typeof input.dshToken !== 'string') return { error: 'invalid-dsh-token' }
    const text = input.dshToken.trim()
    if (text === '') return { value: null }
    const parsed = parseDshAuthInput(text)
    if ('error' in parsed) return { error: 'invalid-dsh-token' }
    return parsed.url === undefined ? { value: parsed.dshToken } : { value: parsed.dshToken, url: parsed.url }
  }
  if (input.token !== undefined) {
    if (typeof input.token !== 'string') return { error: 'invalid-token' }
    const text = input.token.trim()
    if (text === '') return { value: null }
    const parsed = parseAuthToken(text)
    if ('error' in parsed) return { error: 'invalid-token' }
    return { value: parsed.dshToken }
  }
  return { value: null }
}

function oauthHubError(error: unknown): HubError {
  if (error instanceof HubError) return error
  if (error instanceof OAuthError) return new HubError(error.code, error.detail)
  if (error instanceof HostError) return new HubError(error.code, error.detail)
  return new HubError('oauth-unavailable', error instanceof Error ? error.message : String(error))
}

function normalizeSessionRow(row: unknown, hostId: string): NormalizedSession | null {
  if (!isRecord(row)) return null
  const sessionId = typeof row.sessionId === 'string' ? row.sessionId : ''
  if (sessionId === '' || sessionId.length > 256) return null
  let title = null
  if (isRecord(row.projections) && isRecord(row.projections.values) && typeof row.projections.values.title === 'string') {
    const text = row.projections.values.title.trim()
    if (text !== '') title = text.slice(0, 300)
  }
  const cwd = typeof row.cwd === 'string' && row.cwd.trim() !== '' ? row.cwd.slice(0, 1024) : null
  return {
    hostId,
    sessionId: sessionId as SessionSummary['sessionId'],
    title,
    cwd,
    updatedAt: typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
    running: row.running === true,
    blank: row.blank === true,
    origin: typeof row.origin === 'string' ? row.origin as SessionSummary['origin'] : null,
    unread: false,
    failed: false,
  }
}

function normalizeReadState(value: unknown): ReadState | null {
  if (!isRecord(value)) return null
  if (typeof value.sessionId !== 'string' || value.sessionId === '' || value.sessionId.length > 256) return null
  const completedTurn = typeof value.completedTurn === 'number' && Number.isFinite(value.completedTurn) ? value.completedTurn : 0
  const readTurn = typeof value.readTurn === 'number' && Number.isFinite(value.readTurn) ? value.readTurn : 0
  return {
    sessionId: value.sessionId as SessionId,
    completedTurn,
    failed: value.failed === true,
    readTurn,
    manualUnread: value.manualUnread === true,
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

function errorResponse(code: string, status = 400, detail = ''): Response {
  return jsonResponse({ ok: false, error: { code, detail } }, status)
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&': return '&amp;'
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '"': return '&quot;'
      default: return '&#39;'
    }
  })
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
    },
  })
}

const CALLBACK_TEXT: Record<Locale, CallbackText> = {
  en: {
    okTitle: 'Cloudflare Access connected',
    okBody: 'You can close this tab and return to the Multi-host hub.',
    errorTitle: 'Cloudflare Access sign-in failed',
    errorBody: 'Return to the Multi-host hub and try again.',
    reasons: {
      'oauth-expired': 'The sign-in session expired. Start the sign-in again from the hub.',
      'oauth-denied': 'Cloudflare Access denied the sign-in.',
      'oauth-unavailable': 'Managed OAuth is not available for this host. Enable Managed OAuth on its Access application and allow the hub callback URL as a redirect URI (see the README).',
      'oauth-registration-failed': 'Client registration failed. Allow the hub callback URL as a redirect URI on the host\'s Access application (see the README).',
      'oauth-token-failed': 'The authorization code could not be exchanged for a token.',
      'not-found': 'The host was removed before sign-in finished.',
    },
  },
  ja: {
    okTitle: 'Cloudflare Access に接続しました',
    okBody: 'このタブを閉じてマルチホストハブに戻ってください。',
    errorTitle: 'Cloudflare Access のサインインに失敗しました',
    errorBody: 'マルチホストハブに戻ってもう一度お試しください。',
    reasons: {
      'oauth-expired': 'サインインの有効期限が切れました。ハブからもう一度サインインしてください。',
      'oauth-denied': 'Cloudflare Access によりサインインが拒否されました。',
      'oauth-unavailable': 'このホストでは Managed OAuth を利用できません。Access アプリケーションで Managed OAuth を有効にし、ハブのコールバック URL をリダイレクト URI に追加してください（手順は README を参照）。',
      'oauth-registration-failed': 'クライアント登録に失敗しました。Access アプリケーションでハブのコールバック URL をリダイレクト URI に追加してください（手順は README を参照）。',
      'oauth-token-failed': '認可コードをトークンに交換できませんでした。',
      'not-found': 'サインインの完了前にホストが削除されました。',
    },
  },
  zh: {
    okTitle: '已连接 Cloudflare Access',
    okBody: '可以关闭此标签页并返回多主机中心。',
    errorTitle: 'Cloudflare Access 登录失败',
    errorBody: '请返回多主机中心并重试。',
    reasons: {
      'oauth-expired': '登录会话已过期。请从多主机中心重新开始登录。',
      'oauth-denied': 'Cloudflare Access 拒绝了此次登录。',
      'oauth-unavailable': '此主机无法使用 Managed OAuth。请在其 Access 应用上启用 Managed OAuth 并允许中心的回调 URL 作为重定向 URI（步骤见 README）。',
      'oauth-registration-failed': '客户端注册失败。请在主机的 Access 应用上允许中心的回调 URL 作为重定向 URI（步骤见 README）。',
      'oauth-token-failed': '无法用授权码换取令牌。',
      'not-found': '登录完成前主机已被移除。',
    },
  },
}

function callbackPage(result: CallbackResult): string {
  const text = CALLBACK_TEXT[result.locale] ?? CALLBACK_TEXT.en
  const ok = result.ok === true
  const title = ok ? text.okTitle : text.errorTitle
  const body = ok ? text.okBody : text.errorBody
  const reason = ok ? '' : (text.reasons[result.code ?? ''] ?? '')
  const detail = typeof result.detail === 'string' ? result.detail.trim() : ''
  const hostName = typeof result.hostName === 'string' && result.hostName !== '' ? `<p class="host">${escapeHtml(result.hostName)}</p>` : ''
  const reasonHtml = reason === '' ? '' : `<p>${escapeHtml(reason)}</p>`
  const detailHtml = detail === '' ? '' : `<p class="detail">${escapeHtml(detail)}</p>`
  const payload = JSON.stringify({
    type: 'multi-host-hub:oauth',
    ok,
    hostId: result.hostId ?? null,
    code: ok ? null : (result.code ?? null),
    detail: ok ? '' : detail,
  }).replace(/</g, '\\u003c')
  const close = ok ? "if(window.opener&&!window.opener.closed){window.close();}" : ''
  return `<!doctype html>
<html lang="${escapeHtml(result.locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,sans-serif;line-height:1.6;margin:0;padding:32px;color:#1f2937;background:#f8fafc}
main{max-width:480px;margin:0 auto;padding:24px;border:1px solid #dbe3ec;border-radius:10px;background:#fff}
h1{font-size:18px;margin:0 0 12px}
p{margin:8px 0}
.host{font-weight:600}
.detail{color:#6b7280;font-size:12px;overflow-wrap:anywhere}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(body)}</p>
${hostName}
${reasonHtml}
${detailHtml}
</main>
<script>(function(){var data=${payload};try{if(window.opener&&!window.opener.closed){window.opener.postMessage(data,window.location.origin);}${close}}catch(error){}})();</script>
</body>
</html>`
}

function localeFromRequest(request: Request): Locale {
  return normalizeLocale(request.headers.get('accept-language') ?? '')
}

export function createHub({ credentials, logger = console, fetchImpl = fetch, now = () => Date.now(), transportSessionsTimeoutMs, transportSessionsMaxPerHost }: CreateHubDeps): HubRuntime {
  if (credentials === undefined || credentials === null) {
    throw new Error('multi-host-hub: credentials service is required')
  }
  const hostSessionsTimeoutMs = typeof transportSessionsTimeoutMs === 'number' && Number.isFinite(transportSessionsTimeoutMs)
    ? Math.max(1, transportSessionsTimeoutMs)
    : 2500
  const transportSessionsLimit = typeof transportSessionsMaxPerHost === 'number' && Number.isFinite(transportSessionsMaxPerHost)
    ? Math.max(1, Math.floor(transportSessionsMaxPerHost))
    : 10000
  const warn = (message: string): void => {
    try {
      logger.warn(`multi-host-hub: ${message}`)
    } catch {
      // Logging must never change request outcomes.
    }
  }
  let hosts: HostEntry[] = []
  const monitors = new Map<string, Monitor>()
  const oauthStates = new Map<string, OAuthState>()
  const oauthFlows = new Map<string, OAuthFlow>()
  const consumedStates = new Set<string>()
  const stalePendingAttempts = new Set<string>()
  let disposed = false
  let reconcileChain: Promise<void> = Promise.resolve()
  let aggregateCache: { at: number; body: AggregateBody } | null = null
  let aggregateInFlight: Promise<AggregateBody> | null = null
  let transportSessionsCache: { at: number; body: TransportSessionsBody } | null = null
  let transportSessionsInFlight: Promise<TransportSessionsBody> | null = null
  const followStreams = new Set<{ stop: () => void }>()
  const eventConnections = new Map<string, EventConnection>()
  const eventOpenGenerations = new Map<string, number>()
  const transportStreamConnections = new Map<string, TransportStreamConnection>()

  function syncOAuthState(id: string, rawOAuth: unknown, hostUrl: string): void {
    const existing = oauthStates.get(id)
    if (existing !== undefined) {
      if (existing.resource !== new URL(hostUrl).origin) oauthStates.delete(id)
      return
    }
    const state = normalizeOAuthState(rawOAuth)
    if (state !== null) oauthStates.set(id, state)
  }

  function pruneOAuthFlows(nowMs: number): void {
    for (const [state, flow] of [...oauthFlows.entries()]) {
      if (nowMs - flow.createdAt > OAUTH_FLOW_TTL_MS) oauthFlows.delete(state)
    }
  }

  function evictOAuthFlows(): void {
    while (oauthFlows.size > MAX_PENDING_FLOWS) {
      let oldestState: string | undefined
      let oldestAt = Number.POSITIVE_INFINITY
      for (const [state, flow] of oauthFlows) {
        if (flow.createdAt < oldestAt) {
          oldestAt = flow.createdAt
          oldestState = state
        }
      }
      if (oldestState === undefined) break
      oauthFlows.delete(oldestState)
    }
  }

  function restoreOAuthFlow(state: string, flow: OAuthFlow): void {
    if (consumedStates.has(state)) return
    if (oauthFlows.has(state)) return
    const nowMs = now()
    if (nowMs - flow.createdAt > OAUTH_FLOW_TTL_MS) return
    pruneOAuthFlows(nowMs)
    oauthFlows.set(state, flow)
    evictOAuthFlows()
  }

  async function clearStaleOAuthPending(hostId: string, state: string): Promise<boolean> {
    const attemptKey = `${hostId}:${state}`
    if (stalePendingAttempts.has(attemptKey)) return false
    stalePendingAttempts.add(attemptKey)
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if (current === undefined || !isRecord(current.payload)) return undefined
        const pendingRaw = current.payload.oauthPending
        if (pendingRaw === undefined || pendingRaw === null) return undefined
        const pending = normalizeOAuthFlow(pendingRaw, hostId)
        if (pending !== null) {
          if (now() - pending.flow.createdAt <= OAUTH_FLOW_TTL_MS) return undefined
          if (oauthFlows.has(pending.state)) return undefined
          if (state !== '' && pending.state !== state) return undefined
        } else {
          const pendingState = isRecord(pendingRaw) && typeof pendingRaw.state === 'string' ? pendingRaw.state.trim() : ''
          if (pendingState !== '' && oauthFlows.has(pendingState)) return undefined
          if (state !== '' && pendingState !== state) return undefined
        }
        const payload = { ...current.payload }
        delete payload.oauthPending
        return { ...current, payload }
      })
      stalePendingAttempts.delete(attemptKey)
      return true
    } catch (error) {
      warn(`could not clear stale pending OAuth sign-in for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  async function loadHosts(): Promise<HostEntry[]> {
    const entries = await credentials.listRecords()
    const result: HostEntry[] = []
    for (const entry of entries) {
      const key = typeof entry?.key === 'string' ? entry.key : ''
      if (!key.startsWith(`${SCOPE}/`)) continue
      const id = key.slice(SCOPE.length + 1)
      // The hub-wide Cloudflare login was stored here by an earlier setup flow.
      if (id === 'cloudflare') continue
      let record: any
      try {
        record = await credentials.readRecord(key)
      } catch (error) {
        warn(`could not read host ${id}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      const payload = readPayload(record)
      if (payload === null) continue
      const name = normalizeName(payload.name) ?? id
      const auth = readAuthFields(payload)
      if ('error' in auth) {
        warn(`skipping host ${id} with invalid stored settings`)
        continue
      }
      const url = resolveHostUrl(payload.url, auth)
      if ('error' in url) {
        warn(`skipping host ${id} with invalid stored settings`)
        continue
      }
      syncOAuthState(id, payload.oauth, url.value)
      const pendingRaw = payload.oauthPending
      const pending = normalizeOAuthFlow(pendingRaw, id)
      if (pending !== null) {
        if (now() - pending.flow.createdAt <= OAUTH_FLOW_TTL_MS) {
          restoreOAuthFlow(pending.state, pending.flow)
        } else if (!oauthFlows.has(pending.state)) {
          if (await clearStaleOAuthPending(id, pending.state)) consumedStates.delete(pending.state)
        }
      } else if (pendingRaw !== undefined && pendingRaw !== null) {
        const pendingState = isRecord(pendingRaw) && typeof pendingRaw.state === 'string' ? pendingRaw.state.trim() : ''
        if (!(pendingState !== '' && oauthFlows.has(pendingState))) {
          if (await clearStaleOAuthPending(id, pendingState)) {
            if (pendingState !== '') consumedStates.delete(pendingState)
          }
        }
      }
      result.push({ id, name, url: url.value, dshToken: auth.dshToken })
    }
    result.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
    return result
  }

  function markAccessRefresh(monitor: Monitor): void {
    monitor.forceAccess = true
  }

  function startMonitor(host: HostEntry): Monitor {
    const controller = new AbortController()
    const monitor: Monitor = {
      host,
      abort: controller.signal,
      controller,
      stopped: false,
      httpCookie: null,
      cookiePromise: null,
      records: new Map(),
      notifications: 'pending',
      notificationsError: null,
      stream: null,
      forceAccess: false,
      stop: () => {},
    }
    monitor.stop = () => {
      if (monitor.stopped) return
      monitor.stopped = true
      controller.abort()
      try {
        monitor.stream?.cancel()
      } catch {
        // The stream may already be closed.
      }
    }
    monitors.set(host.id, monitor)
    void runStatusMonitor(monitor)
    return monitor
  }

  function applyStatusItem(monitor: Monitor, value: unknown): void {
    if (!isRecord(value)) return
    if (value.type === 'baseline') {
      const next = new Map<string, ReadState>()
      if (Array.isArray(value.items)) {
        for (const item of value.items.slice(0, MAX_READ_RECORDS)) {
          const state = normalizeReadState(item)
          if (state !== null) next.set(state.sessionId, state)
        }
      }
      monitor.records = next
      monitor.notifications = 'ok'
      monitor.notificationsError = null
    } else if (value.type === 'changed') {
      const state = normalizeReadState(value.state)
      if (state === null) return
      monitor.records.set(state.sessionId, state)
      if (monitor.records.size > MAX_READ_RECORDS) {
        const oldest = monitor.records.keys().next()
        if (!oldest.done && oldest.value !== undefined) monitor.records.delete(oldest.value)
      }
      monitor.notifications = 'ok'
      monitor.notificationsError = null
    }
  }

  async function runStatusMonitor(monitor: Monitor): Promise<void> {
    let attempt = 0
    while (!monitor.stopped) {
      let stream: StatusStream | null = null
      try {
        const forceAccess = monitor.forceAccess === true
        monitor.forceAccess = false
        const auth = await authFor(monitor.host, monitor.abort, forceAccess)
        const connection = await connectApi(monitor.host.url, auth, monitor.abort, fetchImpl)
        if (monitor.stopped) break
        stream = await followSessionStatus(monitor.host.url, auth, connection.cookie, monitor.abort)
        monitor.stream = stream
        let resolveDone: () => void = () => {}
        const done = new Promise<void>((resolve) => { resolveDone = resolve })
        let ended = false
        stream.on('item', (value) => {
          applyStatusItem(monitor, value)
          if (monitor.notifications === 'ok') attempt = 0
        })
        stream.on('error', (error) => {
          monitor.notifications = 'error'
          monitor.notificationsError = toHostError(error)
          resolveDone()
        })
        stream.on('end', () => {
          ended = true
          resolveDone()
        })
        stream.on('close', () => resolveDone())
        await done
        if (!monitor.stopped && monitor.notifications !== 'error') {
          monitor.notifications = 'error'
          monitor.notificationsError = new HostError('unreachable', ended ? 'status stream ended' : 'status stream disconnected')
        }
      } catch (error) {
        const failure = toHostError(error)
        if (failure.accessRefresh) markAccessRefresh(monitor)
        if (!monitor.stopped) {
          monitor.notifications = 'error'
          monitor.notificationsError = failure
        }
      } finally {
        monitor.stream = null
        try {
          stream?.cancel()
        } catch {
          // Already closed.
        }
      }
      if (monitor.stopped) break
      attempt = Math.min(attempt + 1, 5)
      await sleep(Math.min(30000, 2000 * 2 ** (attempt - 1)), monitor.abort)
    }
  }

  async function refreshOAuth(host: { id: string }, state: OAuthState, signal: AbortSignal): Promise<string> {
    if (state.refreshing !== null) return state.refreshing
    const pending = (async () => {
      try {
        const tokens = await refreshOAuthToken(state.tokenEndpoint, {
          clientId: state.clientId,
          refreshToken: state.refreshToken,
        }, fetchImpl, signal)
        state.accessToken = tokens.accessToken
        state.refreshToken = tokens.refreshToken === '' ? state.refreshToken : tokens.refreshToken
        state.expiresAt = now() + tokens.expiresIn * 1000
        await persistOAuth(host.id, state)
        return state.accessToken
      } catch (error) {
        if (error instanceof OAuthError) {
          if (error.network) {
            const timedOut = error.detail.includes('timed out') || error.detail.includes('aborted')
            throw new HostError(timedOut ? 'timeout' : 'unreachable', error.detail)
          }
          state.accessToken = ''
          state.refreshToken = ''
          state.expiresAt = 0
          await persistOAuth(host.id, state)
          throw new HostError('access-required', error.detail)
        }
        throw toHostError(error)
      }
    })()
    state.refreshing = pending
    try {
      return await pending
    } finally {
      if (state.refreshing === pending) state.refreshing = null
    }
  }

  async function authFor(host: HostEntry, signal: AbortSignal | undefined, forceAccess = false): Promise<{ dshToken: string; accessToken: string }> {
    const state = oauthStates.get(host.id)
    if (state === undefined) return { dshToken: host.dshToken, accessToken: '' }
    if (state.accessToken === '' && state.refreshToken === '') return { dshToken: host.dshToken, accessToken: '' }
    const nowMs = now()
    if (!forceAccess && state.accessToken !== '' && state.expiresAt - OAUTH_REFRESH_MARGIN_MS > nowMs) {
      return { dshToken: host.dshToken, accessToken: state.accessToken }
    }
    if (state.refreshToken !== '') {
      const accessToken = await refreshOAuth(host, state, signal ?? new AbortController().signal)
      return { dshToken: host.dshToken, accessToken }
    }
    if (state.accessToken !== '' && state.expiresAt > nowMs) {
      return { dshToken: host.dshToken, accessToken: state.accessToken }
    }
    throw new HostError('access-required', 'Cloudflare Access re-authentication is required.')
  }

  async function persistOAuth(hostId: string, state: OAuthState): Promise<void> {
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if (current === undefined || !isRecord(current.payload)) return undefined
        return { ...current, payload: { ...current.payload, oauth: snapshotOAuth(state) } }
      })
    } catch (error) {
      warn(`could not store OAuth tokens for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function persistOAuthPending(hostId: string, state: string, flow: OAuthFlow): Promise<void> {
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if (current === undefined || !isRecord(current.payload)) return undefined
        return {
          ...current,
          payload: {
            ...current.payload,
            oauthPending: {
              state,
              verifier: flow.verifier,
              clientId: flow.clientId,
              tokenEndpoint: flow.tokenEndpoint,
              resource: flow.resource,
              redirectUri: flow.redirectUri,
              locale: flow.locale,
              createdAt: flow.createdAt,
            },
          },
        }
      })
    } catch (error) {
      warn(`could not store pending OAuth sign-in for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function clearOAuthPending(hostId: string, state: string): Promise<boolean> {
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if (current === undefined || !isRecord(current.payload)) return undefined
        const pending = current.payload.oauthPending
        if (!isRecord(pending) || pending.state !== state) return undefined
        const payload = { ...current.payload }
        delete payload.oauthPending
        return { ...current, payload }
      })
      return true
    } catch (error) {
      warn(`could not clear pending OAuth sign-in for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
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
        const auth = await authFor(monitor.host, signal, forceAccess)
        forceAccess = false
        const cookie = await cookieFor(monitor, auth, signal)
        try {
          return await listSessions(monitor.host.url, auth, cookie, signal, fetchImpl)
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

  async function callRemoteRaw(hostId: string, endpoint: string, args: object, signal: AbortSignal | undefined): Promise<RemoteRpcResult> {
    await refreshHosts()
    const host = hosts.find(entry => entry.id === hostId)
    if (host === undefined) throw new HubError('not-found')
    const monitor = monitors.get(hostId)
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const auth = await authFor(host, signal, forceAccess)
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
    await refreshHosts()
    const host = hosts.find(entry => entry.id === hostId)
    if (host === undefined) throw new HubError('not-found')
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const auth = await authFor(host, signal, forceAccess)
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
    await refreshHosts()
    const host = hosts.find(entry => entry.id === hostId)
    if (host === undefined) throw new HubError('not-found')
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const auth = await authFor(host, signal, forceAccess)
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
    await refreshHosts()
    const host = hosts.find(entry => entry.id === hostId)
    if (host === undefined) throw new HubError('not-found')
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const auth = await authFor(host, signal, forceAccess)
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

  function applyHosts(next: HostEntry[]): void {
    const desired = new Map(next.map(host => [host.id, host] as const))
    for (const [id, monitor] of [...monitors.entries()]) {
      const host = desired.get(id)
      if (host === undefined || host.url !== monitor.host.url || host.dshToken !== monitor.host.dshToken) {
        monitor.stop()
        monitors.delete(id)
      }
    }
    for (const id of [...oauthStates.keys()]) {
      const host = desired.get(id)
      if (host === undefined) {
        oauthStates.delete(id)
        continue
      }
      const state = oauthStates.get(id)
      if (state !== undefined && state.resource !== new URL(host.url).origin) oauthStates.delete(id)
    }
    for (const [state, flow] of [...oauthFlows.entries()]) {
      if (!desired.has(flow.hostId)) oauthFlows.delete(state)
    }
    hosts = next
    for (const host of next) {
      if (!monitors.has(host.id)) startMonitor(host)
    }
  }

  function refreshHosts(): Promise<void> {
    reconcileChain = reconcileChain.then(async () => {
      if (disposed) return
      const next = await loadHosts()
      if (disposed) return
      applyHosts(next)
    }).catch((error) => {
      warn(`could not load hosts: ${error instanceof Error ? error.message : String(error)}`)
    })
    return reconcileChain
  }

  function invalidateAggregate(): void {
    aggregateCache = null
    transportSessionsCache = null
  }

  async function computeAggregate(): Promise<AggregateBody> {
    await refreshHosts()
    const currentHosts = [...hosts]
    const entries = await Promise.all(currentHosts.map(async (host) => {
      const monitor = monitors.get(host.id)
      if (monitor === undefined) {
        return { host, rows: [], error: new HostError('unreachable', 'monitor unavailable') }
      }
      const signal = AbortSignal.any([monitor.abort, AbortSignal.timeout(20000)])
      try {
        const rows = await sessionsFor(monitor, signal)
        return { host, rows, error: null }
      } catch (error) {
        return { host, rows: [], error: toHostError(error) }
      }
    }))
    const sessions: VisibleSession[] = []
    const notifications: NotificationItem[] = []
    const hostViews: HostView[] = []
    for (const { host, rows, error } of entries) {
      const monitor = monitors.get(host.id)
      const normalized: NormalizedSession[] = []
      for (const row of rows) {
        const item = normalizeSessionRow(row, host.id)
        if (item !== null) normalized.push(item)
      }
      const byId = new Map(normalized.map(item => [item.sessionId, item] as const))
      const states: Map<string, ReadState> = monitor?.records ?? new Map()
      for (const item of normalized) {
        const state = states.get(item.sessionId)
        if (state === undefined) continue
        const unread = state.manualUnread || state.completedTurn > state.readTurn
        item.unread = unread
        item.failed = unread && state.failed
      }
      const visible: VisibleSession[] = normalized
        .filter(item => item.origin !== 'subagent' && item.origin !== 'side' && !item.blank)
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .slice(0, MAX_OUTPUT_SESSIONS)
        .map(item => ({ ...item, hostName: host.name, hostUrl: host.url }))
      sessions.push(...visible)
      if (error === null && monitor?.notifications === 'ok') {
        for (const state of states.values()) {
          const unread = state.manualUnread || state.completedTurn > state.readTurn
          if (!unread) continue
          const item = byId.get(state.sessionId)
          if (item === undefined || item.origin === 'subagent' || item.blank) continue
          notifications.push({
            hostId: host.id,
            hostName: host.name,
            hostUrl: host.url,
            sessionId: state.sessionId,
            title: item.title,
            kind: state.failed ? 'failed' : 'completed',
            completedTurn: state.completedTurn,
            updatedAt: item.updatedAt,
          })
        }
      }
      hostViews.push({
        id: host.id,
        name: host.name,
        url: host.url,
        status: error === null ? 'ok' : 'error',
        error: error === null ? null : { code: error.code, detail: error.detail },
        notifications: monitor?.notifications ?? 'pending',
        notificationsError: monitor?.notificationsError instanceof HostError
          ? { code: monitor.notificationsError.code, detail: monitor.notificationsError.detail }
          : null,
      })
    }
    sessions.sort((left, right) => right.updatedAt - left.updatedAt)
    notifications.sort((left, right) => right.updatedAt - left.updatedAt)
    return { fetchedAt: now(), hosts: hostViews, sessions, notifications }
  }

  async function aggregate(): Promise<AggregateBody> {
    const cached = aggregateCache
    if (cached !== null && now() - cached.at < AGGREGATE_CACHE_MS) return cached.body
    if (aggregateInFlight !== null) return aggregateInFlight
    let pending: Promise<AggregateBody>
    pending = computeAggregate()
      .then((body) => {
        aggregateCache = { at: now(), body }
        return body
      })
      .finally(() => {
        if (aggregateInFlight === pending) aggregateInFlight = null
      })
    aggregateInFlight = pending
    return pending
  }

  async function saveHost(input: Record<string, any>): Promise<{ id: string; name: string; url: string }> {
    const name = normalizeName(input.name)
    if (name === null) throw new HubError('invalid-name')
    const token = readSaveDshToken(input)
    if ('error' in token) throw new HubError(token.error)
    let url: { value: string }
    if (token.url !== undefined && (input.url === undefined || (typeof input.url === 'string' && input.url.trim() === ''))) {
      url = { value: token.url }
    } else {
      const normalizedUrl = normalizeBaseUrl(input.url)
      if ('error' in normalizedUrl) throw new HubError('invalid-url')
      if (token.url !== undefined && normalizedUrl.value !== token.url) throw new HubError('auth-url-mismatch')
      url = normalizedUrl
    }
    const creating = input.id === undefined
    const id = creating ? `host-${randomUUID()}` : String(input.id)
    if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError('invalid-id')
    if (creating && token.value === null) throw new HubError('invalid-dsh-token')
    let urlChanged = false
    try {
      await credentials.modifyRecord(`${SCOPE}/${id}`, async (current) => {
        if (creating) {
          if (current !== undefined) throw new HubError('invalid-id')
          return { kind: 'grant', payload: { name, url: url.value, dshToken: token.value } }
        }
        if (current === undefined) throw new HubError('not-found')
        const stored = readPayload(current)
        const existingAuth = stored === null ? { error: 'token' } : readAuthFields(stored)
        const existingUrl = stored === null
          ? { error: 'url' }
          : resolveHostUrl(stored.url, 'error' in existingAuth ? {} : existingAuth)
        const existingUrlValue = 'error' in existingUrl ? null : existingUrl.value
        urlChanged = existingUrlValue !== url.value
        const existingDsh = 'error' in existingAuth ? null : existingAuth.dshToken
        const nextDsh = token.value ?? existingDsh
        if (nextDsh === null || nextDsh === '') throw new HubError('invalid-dsh-token')
        const payload: Record<string, any> = { ...current.payload, name, url: url.value, dshToken: nextDsh }
        delete payload.token
        delete payload.accessToken
        if (urlChanged) {
          delete payload.oauth
          delete payload.oauthPending
        }
        return { ...current, payload }
      })
    } catch (error) {
      if (error instanceof HubError) throw error
      throw new HubError('storage', error instanceof Error ? error.message : String(error))
    }
    if (urlChanged) {
      oauthStates.delete(id)
      for (const [state, flow] of [...oauthFlows.entries()]) {
        if (flow.hostId === id) oauthFlows.delete(state)
      }
    }
    invalidateAggregate()
    await refreshHosts()
    return { id, name, url: url.value }
  }

  async function deleteHost(rawId: unknown): Promise<void> {
    const id = typeof rawId === 'string' ? rawId : ''
    if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError('invalid-id')
    const key = `${SCOPE}/${id}`
    let current: unknown
    try {
      current = await credentials.readRecord(key)
    } catch (error) {
      throw new HubError('storage', error instanceof Error ? error.message : String(error))
    }
    if (current === undefined) throw new HubError('not-found')
    try {
      await credentials.deleteRecord(key)
    } catch (error) {
      throw new HubError('storage', error instanceof Error ? error.message : String(error))
    }
    const monitor = monitors.get(id)
    if (monitor !== undefined) {
      monitor.stop()
      monitors.delete(id)
    }
    oauthStates.delete(id)
    for (const [state, flow] of [...oauthFlows.entries()]) {
      if (flow.hostId === id) oauthFlows.delete(state)
    }
    invalidateAggregate()
    await refreshHosts()
  }

  async function startOAuth(input: Record<string, any>): Promise<{ authorizeUrl: string; redirectUri: string }> {
    const id = typeof input.id === 'string' ? input.id : ''
    if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError('invalid-id')
    const origin = normalizeOrigin(input.origin)
    if ('error' in origin) throw new HubError('invalid-origin')
    await refreshHosts()
    const host = hosts.find(entry => entry.id === id)
    if (host === undefined) throw new HubError('not-found')
    const redirectUri = `${origin.value}${OAUTH_CALLBACK_PATH}`
    const signal = AbortSignal.timeout(25000)
    let metadata: OAuthMetadata
    try {
      metadata = await discoverOAuth(host.url, fetchImpl, signal)
    } catch (error) {
      throw oauthHubError(error)
    }
    let clientId = ''
    const existing = oauthStates.get(id)
    if (existing !== undefined && existing.redirectUri === redirectUri && existing.tokenEndpoint === metadata.tokenEndpoint && existing.resource === metadata.resource) {
      clientId = existing.clientId
    }
    if (clientId === '') {
      try {
        const registered = await registerOAuthClient(metadata, { redirectUri, fetchImpl, signal })
        clientId = registered.clientId
      } catch (error) {
        throw oauthHubError(error)
      }
    }
    const pkce = generatePkce()
    const state = generateState()
    const nowMs = now()
    const flow: OAuthFlow = {
      hostId: id,
      verifier: pkce.verifier,
      clientId,
      tokenEndpoint: metadata.tokenEndpoint,
      resource: metadata.resource,
      redirectUri,
      locale: normalizeLocale(input.locale),
      createdAt: nowMs,
    }
    pruneOAuthFlows(nowMs)
    oauthFlows.set(state, flow)
    evictOAuthFlows()
    await persistOAuthPending(id, state, flow)
    const authorizeUrl = buildAuthorizeUrl(metadata, {
      clientId,
      redirectUri,
      challenge: pkce.challenge,
      state,
    })
    return { authorizeUrl, redirectUri }
  }

  async function completeOAuth(params: OAuthCallbackParams): Promise<{ hostId: string; hostName: string }> {
    const state = typeof params.state === 'string' ? params.state : ''
    if (state === '' || consumedStates.has(state)) throw new HubError('oauth-expired')
    let found = oauthFlows.get(state)
    if (found === undefined) {
      await refreshHosts()
      if (consumedStates.has(state)) throw new HubError('oauth-expired')
      found = oauthFlows.get(state)
      if (found === undefined) throw new HubError('oauth-expired')
    }
    const flow = found
    // Consume atomically before any refresh or token exchange so a concurrent
    // callback cannot exchange the same authorization code twice.
    oauthFlows.delete(state)
    consumedStates.add(state)
    const cleared = await clearOAuthPending(flow.hostId, state)
    if (cleared) {
      await reconcileChain
      consumedStates.delete(state)
    }
    if (now() - flow.createdAt > OAUTH_FLOW_TTL_MS) throw new HubError('oauth-expired')
    if (typeof params.error === 'string' && params.error !== '') {
      const description = typeof params.errorDescription === 'string' && params.errorDescription !== '' ? params.errorDescription : params.error
      throw new HubError(params.error === 'access_denied' ? 'oauth-denied' : 'oauth-token-failed', description)
    }
    if (typeof params.code !== 'string' || params.code === '') throw new HubError('oauth-token-failed', 'missing authorization code')
    await refreshHosts()
    const host = hosts.find(entry => entry.id === flow.hostId)
    if (host === undefined) throw new HubError('not-found')
    let tokens: TokenSet
    try {
      tokens = await exchangeOAuthCode(flow.tokenEndpoint, {
        code: params.code,
        clientId: flow.clientId,
        redirectUri: flow.redirectUri,
        verifier: flow.verifier,
      }, fetchImpl, AbortSignal.timeout(25000))
    } catch (error) {
      throw oauthHubError(error)
    }
    const oauth: OAuthState = {
      clientId: flow.clientId,
      tokenEndpoint: flow.tokenEndpoint,
      resource: flow.resource,
      redirectUri: flow.redirectUri,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: now() + tokens.expiresIn * 1000,
      refreshing: null,
    }
    oauthStates.set(flow.hostId, oauth)
    await persistOAuth(flow.hostId, oauth)
    const monitor = monitors.get(flow.hostId)
    if (monitor !== undefined) {
      monitor.stop()
      monitors.delete(flow.hostId)
    }
    invalidateAggregate()
    await refreshHosts()
    return { hostId: flow.hostId, hostName: host.name }
  }

  async function handleHosts(request: Request): Promise<Response> {
    if (request.method === 'GET') {
      await refreshHosts()
      return jsonResponse({
        hosts: hosts.map((host) => {
          const oauth = oauthStates.get(host.id)
          return {
            id: host.id,
            name: host.name,
            url: host.url,
            oauth: oauth === undefined
              ? { connected: false, expiresAt: null }
              : { connected: oauth.accessToken !== '' || oauth.refreshToken !== '', expiresAt: oauth.expiresAt > 0 ? oauth.expiresAt : null },
          }
        }),
      })
    }
    if (request.method !== 'POST') return errorResponse('bad-request', 405)
    let text: string
    try {
      text = await request.text()
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (text.length > MAX_REQUEST_BYTES) return errorResponse('too-large', 413)
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (!isRecord(input)) return errorResponse('bad-request', 400)
    try {
      if (input.action === 'save') {
        const host = await saveHost(input)
        return jsonResponse({ ok: true, host })
      }
      if (input.action === 'delete') {
        await deleteHost(input.id)
        return jsonResponse({ ok: true })
      }
      if (input.action === 'oauth-start') {
        const started = await startOAuth(input)
        return jsonResponse({ ok: true, authorizeUrl: started.authorizeUrl, redirectUri: started.redirectUri })
      }
      throw new HubError('bad-request')
    } catch (error) {
      const failure = error instanceof HubError ? error : new HubError('storage', error instanceof Error ? error.message : String(error))
      const status = failure.code === 'not-found' ? 404 : failure.code === 'storage' ? 500 : 400
      return errorResponse(failure.code, status, failure.detail)
    }
  }

  async function handleSession(request: Request): Promise<Response> {
    if (request.method !== 'POST') return errorResponse('bad-request', 405)
    let text: string
    try {
      text = await request.text()
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (text.length > MAX_SESSION_REQUEST_BYTES) return errorResponse('too-large', 413)
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (!isRecord(input)) return errorResponse('bad-request', 400)
    const hostId = normalizeHostId(input.hostId)
    const sessionId = normalizeSessionId(input.sessionId)
    if (hostId === null || sessionId === null) return errorResponse('bad-request', 400)
    const action = input.action
    if (action !== 'prompt' && action !== 'cancel' && action !== 'markRead') return errorResponse('bad-request', 400)
    let endpoint: string
    let args: object
    if (action === 'prompt') {
      if (typeof input.text !== 'string' || input.text.length > MAX_PROMPT_LENGTH || input.text.trim() === '') {
        return errorResponse('bad-request', 400)
      }
      const mode = input.mode === undefined ? 'queue' : input.mode
      if (mode !== 'queue' && mode !== 'steer') return errorResponse('bad-request', 400)
      endpoint = 'session/prompt'
      args = {
        request: {
          requestId: randomUUID(),
          sessionId,
          mode,
          content: [{ type: 'text', text: input.text }],
        },
      }
    } else if (action === 'cancel') {
      endpoint = 'session/cancel'
      args = { request: { sessionId } }
    } else {
      endpoint = 'sessionStatus/mark'
      args = { sessionId, action: { type: 'read', throughTurn: READ_THROUGH_TURN } }
    }
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30000)])
    try {
      await callRemote(hostId, endpoint, args, signal)
      invalidateAggregate()
      return jsonResponse({ ok: true })
    } catch (error) {
      const failure = error instanceof HubError ? error : toHostError(error)
      return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
    }
  }

  async function handleSessionFollow(request: Request): Promise<Response> {
    if (request.method !== 'GET') return errorResponse('bad-request', 405)
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return errorResponse('bad-request', 400)
    }
    const hostId = normalizeHostId(url.searchParams.get('hostId'))
    const sessionId = normalizeSessionId(url.searchParams.get('sessionId'))
    if (hostId === null || sessionId === null) return errorResponse('bad-request', 400)
    let stream: StatusStream
    try {
      stream = await openRemoteFollow(hostId, sessionId, request.signal)
    } catch (error) {
      const failure = error instanceof HubError ? error : toHostError(error)
      return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
    }
    const encoder = new TextEncoder()
    const encode = (value: unknown): Uint8Array => encoder.encode(`${JSON.stringify(value)}\n`)
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null
    let pending: Uint8Array[] = []
    let finished = false
    let followHandle: { stop: () => void } | null = null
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
      if (followHandle !== null) followStreams.delete(followHandle)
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
      if (pending.length > MAX_FOLLOW_PENDING_FRAMES) {
        pending = [encode({ type: 'error', error: { code: 'too-large', detail: 'stream backlog' } })]
        finish(true)
        return
      }
      flush()
    }
    followHandle = { stop: () => finish(true) }
    followStreams.add(followHandle)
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
          queue(value)
        })
        stream.on('error', (error) => {
          const failure = toHostError(error)
          queue({ type: 'error', error: { code: failure.code, detail: failure.detail } })
          finish(true)
        })
        stream.on('end', () => { finish(true) })
        stream.on('close', () => { finish(true) })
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

  async function handleAggregate(): Promise<Response> {
    try {
      const body = await aggregate()
      return jsonResponse(body)
    } catch (error) {
      return errorResponse('storage', 500, error instanceof Error ? error.message : String(error))
    }
  }

  async function computeTransportSessions(): Promise<TransportSessionsBody> {
    const currentHosts = [...hosts]
    const entries = await Promise.all(currentHosts.map(async (host): Promise<TransportSessionsHost> => {
      const monitor = monitors.get(host.id)
      if (monitor === undefined) {
        return { id: host.id, name: host.name, items: [], error: { code: 'unreachable', detail: 'monitor unavailable' } }
      }
      const signal = AbortSignal.any([monitor.abort, AbortSignal.timeout(hostSessionsTimeoutMs)])
      try {
        const rows = await sessionsFor(monitor, signal)
        return { id: host.id, name: host.name, items: rows.slice(0, transportSessionsLimit), error: null }
      } catch (error) {
        const failure = toHostError(error)
        return { id: host.id, name: host.name, items: [], error: { code: failure.code, detail: failure.detail } }
      }
    }))
    return { hosts: entries }
  }

  async function transportSessions(): Promise<TransportSessionsBody> {
    const cached = transportSessionsCache
    if (cached !== null && now() - cached.at < AGGREGATE_CACHE_MS) return cached.body
    if (transportSessionsInFlight !== null) return transportSessionsInFlight
    let pending: Promise<TransportSessionsBody>
    pending = computeTransportSessions()
      .then((body) => {
        transportSessionsCache = { at: now(), body }
        return body
      })
      .finally(() => {
        if (transportSessionsInFlight === pending) transportSessionsInFlight = null
      })
    transportSessionsInFlight = pending
    return pending
  }

  async function handleTransportSessions(request?: Request): Promise<Response> {
    if (request !== undefined && request.method !== 'GET') return errorResponse('bad-request', 405)
    try {
      await refreshHosts()
      return jsonResponse(await transportSessions())
    } catch (error) {
      return errorResponse('storage', 500, error instanceof Error ? error.message : String(error))
    }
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
      let result: RemoteRpcResult
      if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT) {
        if (!eventConnections.has(`${hostId}:${connectionId}`)) {
          return jsonResponse({
            ok: false,
            error: { code: 'events/unavailable', message: 'events connection is not open', details: {} },
          })
        }
        result = await callRemoteEventsResult(hostId, connectionId as string, input.args, signal)
      } else {
        result = await callRemoteRaw(hostId, endpoint, input.args, signal)
      }
      if (result.ok) {
        if (endpoint === 'session/prompt' || endpoint === 'session/cancel' || endpoint === 'sessionStatus/mark') {
          invalidateAggregate()
        }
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
      if (endpoint === REMOTE_EVENT_RESULT_ENDPOINT && error instanceof HubError && error.code === 'events-unavailable') {
        return jsonResponse({
          ok: false,
          error: { code: 'events/unavailable', message: 'events connection is not open', details: {} },
        })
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
      stream = input.endpoint === REMOTE_EVENT_STREAM_ENDPOINT
        ? await openRemoteEvents(hostId, connectionId as string, request.signal)
        : await openRemoteStreamRaw(hostId, input.endpoint, input.args, request.signal)
    } catch (error) {
      const failure = error instanceof HubError ? error : toHostError(error)
      return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
    }
    const encoder = new TextEncoder()
    const encode = (value: unknown): Uint8Array => encoder.encode(`${JSON.stringify(value)}\n`)
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null
    let pending: Uint8Array[] = []
    let finished = false
    let terminal = false
    let followHandle: { stop: () => void } | null = null
    let streamConnection: TransportStreamConnection | null = null
    if (input.endpoint !== REMOTE_EVENT_STREAM_ENDPOINT && connectionId !== null) {
      const key = `${hostId}:${connectionId}`
      const existing = transportStreamConnections.get(key)
      if (existing !== undefined) {
        transportStreamConnections.delete(key)
        try { existing.stream.cancel() } catch { /* already closed */ }
      }
      streamConnection = { hostId, connectionId, stream }
      transportStreamConnections.set(key, streamConnection)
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
      if (followHandle !== null) followStreams.delete(followHandle)
      if (streamConnection !== null) {
        const key = `${streamConnection.hostId}:${streamConnection.connectionId}`
        if (transportStreamConnections.get(key) === streamConnection) transportStreamConnections.delete(key)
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
    followHandle = { stop: () => finish(true) }
    followStreams.add(followHandle)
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
    const connection = transportStreamConnections.get(key)
    if (connection === undefined) return errorResponse('not-found', 404)
    if (connection.stream.sendItem === undefined) return errorResponse('not-connected', 409)
    try {
      connection.stream.sendItem(input.value)
    } catch (error) {
      const failure = toHostError(error)
      if (transportStreamConnections.get(key) === connection) transportStreamConnections.delete(key)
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
    const connection = transportStreamConnections.get(key)
    if (connection === undefined) return errorResponse('not-found', 404)
    if (connection.stream.sendEnd === undefined) return errorResponse('not-connected', 409)
    try {
      connection.stream.sendEnd()
    } catch (error) {
      const failure = toHostError(error)
      if (transportStreamConnections.get(key) === connection) transportStreamConnections.delete(key)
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
      await refreshHosts()
    } catch (error) {
      const failure = error instanceof HubError ? error : toHostError(error)
      return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
    }
    const host = hosts.find(entry => entry.id === hostId)
    if (host === undefined) return errorResponse('not-found', 404)
    const monitor = monitors.get(hostId)
    // The upload body is streamed and never buffered, so an auth retry can only replay a bodyless request.
    const bodyReplayable = request.body === null
    let forceAccess = false
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let auth: { dshToken: string; accessToken: string }
      let cookie: string
      try {
        auth = await authFor(host, request.signal, forceAccess)
        forceAccess = false
        cookie = monitor !== undefined
          ? await cookieFor(monitor, auth, request.signal)
          : (await connectApi(host.url, auth, request.signal, fetchImpl)).cookie
      } catch (error) {
        const failure = toHostError(error)
        if ((failure.accessRefresh || failure.refresh) && attempt < 2) {
          if (failure.accessRefresh) forceAccess = true
          if (failure.refresh && monitor !== undefined) monitor.httpCookie = null
          continue
        }
        return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
      }
      const target = new URL(joinUrl(host.url, FILE_UPLOAD_PATH.replace(/^\/+/, '')))
      target.searchParams.set('sessionId', sessionId)
      if (name !== null) target.searchParams.set('name', name)
      if (mediaType !== null) target.searchParams.set('mediaType', mediaType)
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
        signal: request.signal,
      }
      if (request.body !== null) {
        init.body = request.body
        init.duplex = 'half'
      }
      let response: Response
      try {
        response = await fetchImpl(target, init)
      } catch (error) {
        const failure = toHostError(error)
        return errorResponse(failure.code, sessionFailureStatus(failure), failure.detail)
      }
      if (isAccessChallengeParts(response.status, header => response.headers.get(header) ?? undefined)) {
        try { await response.body?.cancel() } catch { /* nothing left to read */ }
        if (bodyReplayable && attempt < 2) {
          forceAccess = true
          continue
        }
        const suffix = bodyReplayable ? '' : ' (streaming upload body cannot be replayed)'
        return errorResponse('access-required', 401, `HTTP ${response.status}${suffix}`)
      }
      if (response.status === 401) {
        try { await response.body?.cancel() } catch { /* nothing left to read */ }
        if (monitor !== undefined) monitor.httpCookie = null
        if (bodyReplayable && attempt < 2) continue
        const suffix = bodyReplayable ? '' : ' (streaming upload body cannot be replayed)'
        return errorResponse('auth-failed', 401, `HTTP 401${suffix}`)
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
    return errorResponse('auth-failed', 401)
  }

  async function handleOAuthCallback(request: Request): Promise<Response> {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return htmlResponse(callbackPage({ ok: false, locale: 'en', code: 'oauth-token-failed', detail: 'invalid callback URL' }), 400)
    }
    const state = url.searchParams.get('state') ?? ''
    let pending = oauthFlows.get(state)
    if (pending === undefined && state !== '') {
      await refreshHosts()
      pending = oauthFlows.get(state)
    }
    const locale = pending?.locale ?? localeFromRequest(request)
    const code = url.searchParams.get('code') ?? ''
    const error = url.searchParams.get('error') ?? ''
    const errorDescription = url.searchParams.get('error_description') ?? ''
    try {
      const completed = await completeOAuth({ state, code, error, errorDescription })
      return htmlResponse(callbackPage({ ok: true, locale, hostId: completed.hostId, hostName: completed.hostName }))
    } catch (failure) {
      const codeName = failure instanceof HubError ? failure.code : 'oauth-token-failed'
      const detail = failure instanceof HubError ? failure.detail : failure instanceof Error ? failure.message : String(failure)
      return htmlResponse(callbackPage({
        ok: false,
        locale,
        hostId: pending?.hostId ?? null,
        code: codeName,
        detail,
      }), 400)
    }
  }

  async function start(): Promise<void> {
    await refreshHosts()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    for (const connection of [...eventConnections.values()]) {
      try { connection.stream.cancel() } catch { /* already closed */ }
    }
    eventConnections.clear()
    eventOpenGenerations.clear()
    for (const connection of [...transportStreamConnections.values()]) {
      try { connection.stream.cancel() } catch { /* already closed */ }
    }
    transportStreamConnections.clear()
    for (const handle of [...followStreams]) handle.stop()
    followStreams.clear()
    for (const monitor of monitors.values()) monitor.stop()
    monitors.clear()
    oauthFlows.clear()
    oauthStates.clear()
    consumedStates.clear()
    stalePendingAttempts.clear()
    aggregateCache = null
    aggregateInFlight = null
    transportSessionsCache = null
    transportSessionsInFlight = null
  }

  return {
    start,
    dispose,
    refreshHosts,
    invalidateAggregate,
    handleHosts,
    handleAggregate,
    handleOAuthCallback,
    handleSession,
    handleSessionFollow,
    handleTransportSessions,
    handleTransportRpc,
    handleTransportStream,
    handleTransportStreamItem,
    handleTransportStreamEnd,
    handleTransportUpload,
  }
}
