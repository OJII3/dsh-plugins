/**
 * Host-side multi-host hub: persists host entries in the credentials store,
 * keeps one notification stream per host, authenticates to hosts behind
 * Cloudflare Access through Managed OAuth, and aggregates Session lists and
 * unread read-state notifications for the browse page.
 */
import { randomUUID } from 'node:crypto'
import type { ApiCookie, StatusStream } from './remote.js'
import {
  HostError,
  connectApi,
  followSessionStatus,
  listSessions,
  normalizeBaseUrl,
  normalizeDshToken,
  parseAuthToken,
  parseDshAuthInput,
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
import type { CloudflareConfig } from './cloudflare.js'
import {
  CLOUDFLARE_API_BASE,
  CLOUDFLARE_OAUTH_AUTHORIZE_URL,
  CLOUDFLARE_OAUTH_CLIENT_ID,
  CLOUDFLARE_OAUTH_REDIRECT_URI,
  CLOUDFLARE_OAUTH_TOKEN_URL,
  CLOUDFLARE_RECORD_ID,
  appDomainMatchesHost,
  buildCloudflareAuthorizeUrl,
  cloudflareApiErrorDetail,
  isCloudflareAccountId,
  isCloudflareAppId,
  mergeAccessOAuthConfiguration,
  toAccessAppUpdateBody,
} from './cloudflare.js'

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

interface CloudflareFlow {
  hostId: string
  verifier: string
  redirectUri: string
  createdAt: number
}

interface CloudflareTokens {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

interface ReadState {
  sessionId: string
  completedTurn: number
  failed: boolean
  readTurn: number
  manualUnread: boolean
}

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

interface StoredPayload {
  name: unknown
  url: unknown
  dshToken: unknown
  token: unknown
  oauth: unknown
}

interface NormalizedSession {
  hostId: string
  sessionId: string
  title: string | null
  cwd: string | null
  updatedAt: number
  running: boolean
  blank: boolean
  origin: string | null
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

interface CloudflareApiOptions {
  body?: unknown
  signal?: AbortSignal
}

interface CreateHubDeps {
  credentials: CredentialsService
  logger?: Logger
  fetchImpl?: typeof fetch
  now?: () => number
  cloudflare?: Partial<CloudflareConfig>
}

export interface HubRuntime {
  start(): Promise<void>
  dispose(): void
  refreshHosts(): Promise<void>
  invalidateAggregate(): void
  invalidateCloudflareTokens(): void
  handleHosts(request: Request): Promise<Response>
  handleAggregate(): Promise<Response>
  handleOAuthCallback(request: Request): Promise<Response>
}

const MAX_OUTPUT_SESSIONS = 500
const MAX_READ_RECORDS = 2000
const AGGREGATE_CACHE_MS = 1500
const MAX_REQUEST_BYTES = 16384
const OAUTH_FLOW_TTL_MS = 10 * 60 * 1000
const OAUTH_REFRESH_MARGIN_MS = 60 * 1000
const MAX_PENDING_FLOWS = 50
const OAUTH_CALLBACK_PATH = '/api/multi-host-hub/oauth/callback'
const CLOUDFLARE_REFRESH_MARGIN_MS = 60 * 1000
const CLOUDFLARE_REQUEST_TIMEOUT_MS = 25000
const CLOUDFLARE_TOKEN_RECORD_KEY = `${SCOPE}/${CLOUDFLARE_RECORD_ID}`
const CLOUDFLARE_ACCOUNTS_PER_PAGE = 50
const CLOUDFLARE_APPS_PER_PAGE = 1000
const CLOUDFLARE_MAX_PAGES = 20
const CLOUDFLARE_VERIFY_RETRY_MS = 300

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

function readPayload(record: unknown): StoredPayload | null {
  if (!isRecord(record) || record.kind !== 'grant' || !isRecord(record.payload)) return null
  const { name, url, dshToken, token, oauth } = record.payload
  return { name, url, dshToken, token, oauth }
}

function readAuthFields(payload: { dshToken: unknown; token: unknown }): { dshToken: string } | { error: 'token' } {
  if (typeof payload.dshToken === 'string') {
    const dsh = normalizeDshToken(payload.dshToken)
    if ('error' in dsh) return { error: 'token' }
    return { dshToken: dsh.value }
  }
  if (typeof payload.token === 'string') {
    const parsed = parseAuthToken(payload.token)
    if ('error' in parsed) return { error: 'token' }
    return { dshToken: parsed.dshToken }
  }
  return { error: 'token' }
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

function readCloudflareTokens(record: unknown): CloudflareTokens | null {
  if (!isRecord(record) || record.kind !== 'grant' || !isRecord(record.payload)) return null
  const raw = record.payload.cloudflare
  if (!isRecord(raw)) return null
  const accessToken = typeof raw.accessToken === 'string' ? raw.accessToken : ''
  const refreshToken = typeof raw.refreshToken === 'string' ? raw.refreshToken : ''
  const expiresAt = typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt) ? raw.expiresAt : 0
  if (accessToken === '' && refreshToken === '') return null
  return { accessToken, refreshToken, expiresAt }
}

function snapshotCloudflareTokens(tokens: CloudflareTokens): CloudflareTokens {
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
  }
}

function cloudflareOption(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  return value.trim()
}

function requestOriginHeader(request: Request | null | undefined): string {
  const headers = request === undefined || request === null ? undefined : request.headers
  if (headers === undefined || headers === null || typeof headers.get !== 'function') return ''
  const value = headers.get('origin')
  return typeof value === 'string' ? value.trim() : ''
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function isTerminalRefreshFailure(error: OAuthError): boolean {
  if (error.network) return false
  if (error.providerError === 'invalid_grant' || error.providerError === 'invalid_token') return true
  return /^HTTP (400|401)\b/.test(error.detail)
}

function hasManagedOAuth(raw: unknown, callbackUri: string): boolean {
  if (!isRecord(raw)) return false
  if (raw.enabled !== true) return false
  const registration = isRecord(raw.dynamic_client_registration) ? raw.dynamic_client_registration : {}
  if (registration.enabled !== true) return false
  const allowedUris = Array.isArray(registration.allowed_uris) ? registration.allowed_uris : []
  return allowedUris.includes(callbackUri)
}

function isAccessOAuthUpToDate(raw: unknown, callbackUri: string): boolean {
  if (!hasManagedOAuth(raw, callbackUri)) return false
  if (!isRecord(raw)) return false
  const grant = isRecord(raw.grant) ? raw.grant : {}
  return typeof grant.access_token_lifetime === 'string' && grant.access_token_lifetime !== ''
    && typeof grant.session_duration === 'string' && grant.session_duration !== ''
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
    sessionId,
    title,
    cwd,
    updatedAt: typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
    running: row.running === true,
    blank: row.blank === true,
    origin: typeof row.origin === 'string' ? row.origin : null,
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
    sessionId: value.sessionId,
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
      'oauth-unavailable': 'Managed OAuth is not available for this host. Use Cloudflare Access setup on the Hosts tab to enable it (see the README).',
      'oauth-registration-failed': 'Client registration failed. Use Cloudflare Access setup on the Hosts tab to allow the hub callback URL as a redirect URI (see the README).',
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
      'oauth-unavailable': 'このホストでは Managed OAuth を利用できません。「ホスト」タブの Cloudflare Access セットアップで有効にしてください（手順は README を参照）。',
      'oauth-registration-failed': 'クライアント登録に失敗しました。「ホスト」タブの Cloudflare Access セットアップでハブのコールバック URL をリダイレクト URI に追加してください（手順は README を参照）。',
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
      'oauth-unavailable': '此主机无法使用 Managed OAuth。请在“主机”标签页使用 Cloudflare Access 设置启用它（步骤见 README）。',
      'oauth-registration-failed': '客户端注册失败。请在“主机”标签页使用 Cloudflare Access 设置允许中心的回调 URL 作为重定向 URI（步骤见 README）。',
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

export function createHub({ credentials, logger = console, fetchImpl = fetch, now = () => Date.now(), cloudflare }: CreateHubDeps): HubRuntime {
  if (credentials === undefined || credentials === null) {
    throw new Error('multi-host-hub: credentials service is required')
  }
  const cloudflareOptions = isRecord(cloudflare) ? cloudflare : {}
  const cloudflareConfig = {
    clientId: cloudflareOption(cloudflareOptions.clientId, CLOUDFLARE_OAUTH_CLIENT_ID),
    redirectUri: cloudflareOption(cloudflareOptions.redirectUri, CLOUDFLARE_OAUTH_REDIRECT_URI),
    authorizeUrl: cloudflareOption(cloudflareOptions.authorizeUrl, CLOUDFLARE_OAUTH_AUTHORIZE_URL),
    tokenUrl: cloudflareOption(cloudflareOptions.tokenUrl, CLOUDFLARE_OAUTH_TOKEN_URL),
    apiBase: cloudflareOption(cloudflareOptions.apiBase, CLOUDFLARE_API_BASE),
  }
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
  const cfFlows = new Map<string, CloudflareFlow>()
  let cloudflareTokens: CloudflareTokens | null | undefined
  let cloudflareTokensLoad: Promise<CloudflareTokens | null> | null = null
  let cloudflareRefresh: Promise<string> | null = null
  let disposed = false
  let reconcileChain: Promise<void> = Promise.resolve()
  let aggregateCache: { at: number; body: AggregateBody } | null = null
  let aggregateInFlight: Promise<AggregateBody> | null = null

  function syncOAuthState(id: string, rawOAuth: unknown, hostUrl: string): void {
    const existing = oauthStates.get(id)
    if (existing !== undefined) {
      if (existing.resource !== new URL(hostUrl).origin) oauthStates.delete(id)
      return
    }
    const state = normalizeOAuthState(rawOAuth)
    if (state !== null) oauthStates.set(id, state)
  }

  async function loadHosts(): Promise<HostEntry[]> {
    const entries = await credentials.listRecords()
    const result: HostEntry[] = []
    for (const entry of entries) {
      const key = typeof entry?.key === 'string' ? entry.key : ''
      if (!key.startsWith(`${SCOPE}/`)) continue
      const id = key.slice(SCOPE.length + 1)
      if (id === CLOUDFLARE_RECORD_ID) continue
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
      const url = normalizeBaseUrl(payload.url)
      const auth = readAuthFields(payload)
      if ('error' in url || 'error' in auth) {
        warn(`skipping host ${id} with invalid stored settings`)
        continue
      }
      syncOAuthState(id, payload.oauth, url.value)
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

  async function loadCloudflareTokens(): Promise<CloudflareTokens | null> {
    if (cloudflareTokens !== undefined) return cloudflareTokens
    if (cloudflareTokensLoad !== null) return cloudflareTokensLoad
    const pending = (async () => {
      try {
        const record = await credentials.readRecord(CLOUDFLARE_TOKEN_RECORD_KEY)
        cloudflareTokens = readCloudflareTokens(record)
      } catch (error) {
        warn(`could not read Cloudflare tokens: ${error instanceof Error ? error.message : String(error)}`)
        return null
      }
      return cloudflareTokens
    })()
    cloudflareTokensLoad = pending
    try {
      return await pending
    } finally {
      if (cloudflareTokensLoad === pending) cloudflareTokensLoad = null
    }
  }

  function invalidateCloudflareTokens(): void {
    cloudflareTokens = undefined
    cloudflareTokensLoad = null
  }

  async function persistCloudflareTokens(tokens: CloudflareTokens, options: { keepInMemory?: boolean } = {}): Promise<void> {
    const snapshot = snapshotCloudflareTokens(tokens)
    try {
      await credentials.modifyRecord(CLOUDFLARE_TOKEN_RECORD_KEY, async (current) => {
        const base = isRecord(current) ? current : { kind: 'grant', payload: {} }
        const payload = isRecord(base.payload) ? base.payload : {}
        return { ...base, kind: 'grant', payload: { ...payload, cloudflare: snapshotCloudflareTokens(snapshot) } }
      })
    } catch (error) {
      if (options.keepInMemory === true) cloudflareTokens = snapshot
      throw new HubError('storage', error instanceof Error ? error.message : String(error))
    }
    cloudflareTokens = snapshot
  }

  async function clearCloudflareTokens(): Promise<void> {
    cloudflareTokens = null
    try {
      await credentials.deleteRecord(CLOUDFLARE_TOKEN_RECORD_KEY)
    } catch (error) {
      warn(`could not clear Cloudflare tokens: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function refreshCloudflareToken(): Promise<string> {
    if (cloudflareRefresh !== null) return cloudflareRefresh
    const pending = (async () => {
      const tokens = await loadCloudflareTokens()
      if (tokens === null || tokens.refreshToken === '') {
        await clearCloudflareTokens()
        throw new HubError('cf-login-required')
      }
      let refreshed: TokenSet
      try {
        refreshed = await refreshOAuthToken(cloudflareConfig.tokenUrl, {
          clientId: cloudflareConfig.clientId,
          refreshToken: tokens.refreshToken,
        }, fetchImpl, AbortSignal.timeout(CLOUDFLARE_REQUEST_TIMEOUT_MS))
      } catch (error) {
        const detail = error instanceof OAuthError ? error.detail : error instanceof Error ? error.message : String(error)
        if (error instanceof OAuthError && isTerminalRefreshFailure(error)) {
          await clearCloudflareTokens()
          throw new HubError('cf-login-required', detail)
        }
        throw new HubError('cf-api-failed', detail)
      }
      const next = {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken === '' ? tokens.refreshToken : refreshed.refreshToken,
        expiresAt: now() + refreshed.expiresIn * 1000,
      }
      try {
        await persistCloudflareTokens(next, { keepInMemory: true })
      } catch (error) {
        warn(`could not store refreshed Cloudflare tokens: ${error instanceof Error ? error.message : String(error)}`)
      }
      return next.accessToken
    })()
    cloudflareRefresh = pending
    try {
      return await pending
    } finally {
      if (cloudflareRefresh === pending) cloudflareRefresh = null
    }
  }

  async function cloudflareAccessToken(forceRefresh: boolean): Promise<string> {
    if (forceRefresh) return refreshCloudflareToken()
    const tokens = await loadCloudflareTokens()
    if (tokens === null) throw new HubError('cf-login-required')
    const nowMs = now()
    if (tokens.accessToken !== '' && tokens.expiresAt - CLOUDFLARE_REFRESH_MARGIN_MS > nowMs) return tokens.accessToken
    if (tokens.refreshToken === '') {
      if (tokens.accessToken !== '' && tokens.expiresAt > nowMs) return tokens.accessToken
      await clearCloudflareTokens()
      throw new HubError('cf-login-required')
    }
    return refreshCloudflareToken()
  }

  async function cloudflareApi(method: string, path: string, options: CloudflareApiOptions = {}): Promise<any> {
    const envelope = await cloudflareApiEnvelope(method, path, options)
    return envelope.result
  }

  async function cloudflareApiEnvelope(method: string, path: string, options: CloudflareApiOptions = {}): Promise<{ result: any; info: Record<string, any> | null }> {
    const signal = options.signal ?? AbortSignal.timeout(CLOUDFLARE_REQUEST_TIMEOUT_MS)
    let accessToken = await cloudflareAccessToken(false)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response: Response
      try {
        response = await fetchImpl(`${cloudflareConfig.apiBase.replace(/\/+$/, '')}${path}`, {
          method,
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${accessToken}`,
            ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
          signal,
        })
      } catch (error) {
        throw new HubError('cf-api-failed', error instanceof Error ? error.message : String(error))
      }
      let payload: unknown = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (response.status === 401) {
        if (attempt === 0) {
          accessToken = await cloudflareAccessToken(true)
          continue
        }
        throw new HubError('cf-login-required', cloudflareApiErrorDetail(payload, response.status))
      }
      if (response.status === 403) {
        throw new HubError('cf-forbidden', cloudflareApiErrorDetail(payload, response.status))
      }
      if (!response.ok || !isRecord(payload) || payload.success !== true) {
        throw new HubError('cf-api-failed', cloudflareApiErrorDetail(payload, response.status))
      }
      return { result: payload.result, info: isRecord(payload.result_info) ? payload.result_info : null }
    }
    throw new HubError('cf-api-failed', 'Cloudflare API request was not authorized.')
  }

  async function cloudflareListPages(path: string, perPage: number): Promise<unknown[]> {
    const rows: unknown[] = []
    for (let page = 1; page <= CLOUDFLARE_MAX_PAGES; page += 1) {
      const before = rows.length
      const envelope = await cloudflareApiEnvelope('GET', `${path}?per_page=${perPage}&page=${page}`)
      if (Array.isArray(envelope.result)) rows.push(...envelope.result)
      const info = envelope.info
      if (info === null || rows.length === before) break
      const totalPages: number | null = typeof info.total_pages === 'number' && Number.isFinite(info.total_pages) ? info.total_pages : null
      if (totalPages !== null) {
        if (page >= totalPages) break
        continue
      }
      const totalCount: number | null = typeof info.total_count === 'number' && Number.isFinite(info.total_count) ? info.total_count : null
      if (totalCount === null || rows.length >= totalCount) break
    }
    return rows
  }

  async function cookieFor(monitor: Monitor, auth: { dshToken: string; accessToken: string }, signal: AbortSignal): Promise<string> {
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
    for (const [state, flow] of [...cfFlows.entries()]) {
      if (!desired.has(flow.hostId)) cfFlows.delete(state)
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
        const existingUrl = stored === null ? { error: 'url' } : normalizeBaseUrl(stored.url)
        const existingUrlValue = 'error' in existingUrl ? null : existingUrl.value
        urlChanged = existingUrlValue !== url.value
        const existingDsh = 'error' in existingAuth ? null : existingAuth.dshToken
        const nextDsh = token.value ?? existingDsh
        if (nextDsh === null || nextDsh === '') throw new HubError('invalid-dsh-token')
        const payload: Record<string, any> = { ...current.payload, name, url: url.value, dshToken: nextDsh }
        delete payload.token
        delete payload.accessToken
        if (urlChanged) delete payload.oauth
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
      for (const [state, flow] of [...cfFlows.entries()]) {
        if (flow.hostId === id) cfFlows.delete(state)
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
    for (const [state, flow] of [...cfFlows.entries()]) {
      if (flow.hostId === id) cfFlows.delete(state)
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
    for (const [key, flow] of [...oauthFlows.entries()]) {
      if (nowMs - flow.createdAt > OAUTH_FLOW_TTL_MS) oauthFlows.delete(key)
    }
    while (oauthFlows.size >= MAX_PENDING_FLOWS) {
      const oldest = oauthFlows.keys().next()
      if (oldest.done || oldest.value === undefined) break
      oauthFlows.delete(oldest.value)
    }
    oauthFlows.set(state, {
      hostId: id,
      verifier: pkce.verifier,
      clientId,
      tokenEndpoint: metadata.tokenEndpoint,
      resource: metadata.resource,
      redirectUri,
      locale: normalizeLocale(input.locale),
      createdAt: nowMs,
    })
    const authorizeUrl = buildAuthorizeUrl(metadata, {
      clientId,
      redirectUri,
      challenge: pkce.challenge,
      state,
    })
    return { authorizeUrl, redirectUri }
  }

  async function completeOAuth(params: OAuthCallbackParams): Promise<{ hostId: string; hostName: string }> {
    const flow = typeof params.state === 'string' ? oauthFlows.get(params.state) : undefined
    if (flow === undefined) throw new HubError('oauth-expired')
    oauthFlows.delete(params.state)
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

  function requireCloudflareConfigured(): void {
    if (cloudflareConfig.clientId === '') throw new HubError('cf-not-configured')
  }

  function pruneCloudflareFlows(nowMs: number): void {
    for (const [key, flow] of [...cfFlows.entries()]) {
      if (nowMs - flow.createdAt > OAUTH_FLOW_TTL_MS) cfFlows.delete(key)
    }
    while (cfFlows.size >= MAX_PENDING_FLOWS) {
      const oldest = cfFlows.keys().next()
      if (oldest.done || oldest.value === undefined) break
      cfFlows.delete(oldest.value)
    }
  }

  async function startCloudflareLogin(input: Record<string, any>): Promise<{ authorizeUrl: string; redirectUri: string }> {
    requireCloudflareConfigured()
    const id = typeof input.id === 'string' ? input.id : ''
    if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError('invalid-id')
    await refreshHosts()
    const host = hosts.find(entry => entry.id === id)
    if (host === undefined) throw new HubError('not-found')
    const pkce = generatePkce()
    const state = generateState()
    const nowMs = now()
    pruneCloudflareFlows(nowMs)
    cfFlows.set(state, {
      hostId: id,
      verifier: pkce.verifier,
      redirectUri: cloudflareConfig.redirectUri,
      createdAt: nowMs,
    })
    const authorizeUrl = buildCloudflareAuthorizeUrl(cloudflareConfig, { challenge: pkce.challenge, state })
    return { authorizeUrl, redirectUri: cloudflareConfig.redirectUri }
  }

  async function completeCloudflareLogin(params: OAuthCallbackParams): Promise<void> {
    requireCloudflareConfigured()
    const flow = typeof params.state === 'string' ? cfFlows.get(params.state) : undefined
    if (flow === undefined) throw new HubError('cf-expired')
    cfFlows.delete(params.state)
    if (now() - flow.createdAt > OAUTH_FLOW_TTL_MS) throw new HubError('cf-expired')
    if (typeof params.error === 'string' && params.error !== '') {
      const description = typeof params.errorDescription === 'string' && params.errorDescription !== '' ? params.errorDescription : params.error
      throw new HubError(params.error === 'access_denied' ? 'cf-denied' : 'cf-token-failed', description)
    }
    if (typeof params.code !== 'string' || params.code === '') throw new HubError('cf-token-failed', 'missing authorization code')
    let tokens: TokenSet
    try {
      tokens = await exchangeOAuthCode(cloudflareConfig.tokenUrl, {
        code: params.code,
        clientId: cloudflareConfig.clientId,
        redirectUri: flow.redirectUri,
        verifier: flow.verifier,
      }, fetchImpl, AbortSignal.timeout(CLOUDFLARE_REQUEST_TIMEOUT_MS))
    } catch (error) {
      const detail = error instanceof OAuthError ? error.detail : error instanceof Error ? error.message : String(error)
      throw new HubError('cf-token-failed', detail)
    }
    await persistCloudflareTokens({
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: now() + tokens.expiresIn * 1000,
    })
  }

  async function listCloudflareAccounts(): Promise<{ id: string; name: string }[]> {
    requireCloudflareConfigured()
    const result = await cloudflareListPages('/accounts', CLOUDFLARE_ACCOUNTS_PER_PAGE)
    const accounts: { id: string; name: string }[] = []
    if (Array.isArray(result)) {
      for (const entry of result) {
        if (!isRecord(entry) || !isCloudflareAccountId(entry.id)) continue
        const name = typeof entry.name === 'string' && entry.name.trim() !== '' ? entry.name.trim() : entry.id
        accounts.push({ id: entry.id, name })
      }
    }
    return accounts
  }

  async function listCloudflareApps(input: Record<string, any>): Promise<{ id: string; name: string; domain: string; type: string; matchesHost: boolean }[]> {
    requireCloudflareConfigured()
    const hostId = typeof input.hostId === 'string' ? input.hostId : ''
    if (!/^host-[a-z0-9-]{1,80}$/.test(hostId)) throw new HubError('invalid-id')
    const accountId = typeof input.accountId === 'string' ? input.accountId : ''
    if (!isCloudflareAccountId(accountId)) throw new HubError('invalid-id')
    await refreshHosts()
    const host = hosts.find(entry => entry.id === hostId)
    if (host === undefined) throw new HubError('not-found')
    const hostHostname = new URL(host.url).hostname.toLowerCase()
    const result = await cloudflareListPages(`/accounts/${accountId}/access/apps`, CLOUDFLARE_APPS_PER_PAGE)
    const apps: { id: string; name: string; domain: string; type: string; matchesHost: boolean }[] = []
    if (Array.isArray(result)) {
      for (const entry of result) {
        if (!isRecord(entry) || !isCloudflareAppId(entry.id)) continue
        const domain = typeof entry.domain === 'string' ? entry.domain : ''
        apps.push({
          id: entry.id,
          name: typeof entry.name === 'string' ? entry.name : '',
          domain,
          type: typeof entry.type === 'string' ? entry.type : '',
          matchesHost: appDomainMatchesHost(domain, hostHostname),
        })
      }
    }
    apps.sort((left, right) => Number(right.matchesHost) - Number(left.matchesHost))
    return apps
  }

  async function resolveCloudflareSetupInput(input: Record<string, any>, request: Request | undefined): Promise<{ host: HostEntry; accountId: string; appId: string; origin: string }> {
    const hostId = typeof input.hostId === 'string' ? input.hostId : ''
    if (!/^host-[a-z0-9-]{1,80}$/.test(hostId)) throw new HubError('invalid-id')
    const accountId = typeof input.accountId === 'string' ? input.accountId : ''
    if (!isCloudflareAccountId(accountId)) throw new HubError('invalid-id')
    const appId = typeof input.appId === 'string' ? input.appId : ''
    if (!isCloudflareAppId(appId)) throw new HubError('invalid-id')
    const origin = normalizeOrigin(input.origin)
    if ('error' in origin) throw new HubError('invalid-origin')
    const requestOrigin = requestOriginHeader(request)
    if (requestOrigin !== '') {
      const header = normalizeOrigin(requestOrigin)
      if ('error' in header || header.value !== origin.value) throw new HubError('invalid-origin')
    }
    await refreshHosts()
    const host = hosts.find(entry => entry.id === hostId)
    if (host === undefined) throw new HubError('not-found')
    return { host, accountId, appId, origin: origin.value }
  }

  async function getCloudflareApp(accountId: string, appId: string): Promise<Record<string, any>> {
    const result = await cloudflareApi('GET', `/accounts/${accountId}/access/apps/${appId}`)
    if (!isRecord(result)) throw new HubError('cf-api-failed', 'Cloudflare returned an invalid Access application.')
    return result
  }

  async function previewCloudflareSetup(input: Record<string, any>, request: Request | undefined): Promise<Record<string, unknown>> {
    requireCloudflareConfigured()
    const { host, accountId, appId, origin } = await resolveCloudflareSetupInput(input, request)
    const app = await getCloudflareApp(accountId, appId)
    const merged = mergeAccessOAuthConfiguration(app.oauth_configuration, `${origin}${OAUTH_CALLBACK_PATH}`)
    const domain = typeof app.domain === 'string' ? app.domain : ''
    return {
      app: {
        name: typeof app.name === 'string' ? app.name : '',
        domain,
      },
      matchesHost: appDomainMatchesHost(domain, new URL(host.url).hostname),
      ...merged.preview,
    }
  }

  async function applyCloudflareSetup(input: Record<string, any>, request: Request | undefined): Promise<{ verified: boolean }> {
    requireCloudflareConfigured()
    const { host, accountId, appId, origin } = await resolveCloudflareSetupInput(input, request)
    const app = await getCloudflareApp(accountId, appId)
    const callbackUri = `${origin}${OAUTH_CALLBACK_PATH}`
    if (!isAccessOAuthUpToDate(app.oauth_configuration, callbackUri)) {
      const merged = mergeAccessOAuthConfiguration(app.oauth_configuration, callbackUri)
      const body = toAccessAppUpdateBody(app)
      body.oauth_configuration = merged.oauthConfiguration
      await cloudflareApi('PUT', `/accounts/${accountId}/access/apps/${appId}`, { body })
      let saved = await getCloudflareApp(accountId, appId)
      if (!hasManagedOAuth(saved.oauth_configuration, callbackUri)) {
        await delay(CLOUDFLARE_VERIFY_RETRY_MS)
        saved = await getCloudflareApp(accountId, appId)
      }
      if (!hasManagedOAuth(saved.oauth_configuration, callbackUri)) {
        throw new HubError('cf-api-failed', 'Cloudflare did not keep the Managed OAuth settings on the Access application.')
      }
    }
    let verified = false
    try {
      await discoverOAuth(host.url, fetchImpl, AbortSignal.timeout(CLOUDFLARE_REQUEST_TIMEOUT_MS))
      verified = true
    } catch {
      verified = false
    }
    return { verified }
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
      if (input.action === 'cf-login-start') {
        const started = await startCloudflareLogin(input)
        return jsonResponse({ ok: true, authorizeUrl: started.authorizeUrl, redirectUri: started.redirectUri })
      }
      if (input.action === 'cf-login-complete') {
        await completeCloudflareLogin({
          state: typeof input.state === 'string' ? input.state : '',
          code: typeof input.code === 'string' ? input.code : '',
          error: typeof input.error === 'string' ? input.error : '',
          errorDescription: typeof input.error_description === 'string' ? input.error_description : '',
        })
        return jsonResponse({ ok: true })
      }
      if (input.action === 'cf-setup-accounts') {
        const accounts = await listCloudflareAccounts()
        return jsonResponse({ ok: true, accounts })
      }
      if (input.action === 'cf-setup-apps') {
        const apps = await listCloudflareApps(input)
        return jsonResponse({ ok: true, apps })
      }
      if (input.action === 'cf-setup-preview') {
        const preview = await previewCloudflareSetup(input, request)
        return jsonResponse({ ok: true, preview })
      }
      if (input.action === 'cf-setup-apply') {
        const applied = await applyCloudflareSetup(input, request)
        return jsonResponse({ ok: true, applied: true, verified: applied.verified })
      }
      throw new HubError('bad-request')
    } catch (error) {
      const failure = error instanceof HubError ? error : new HubError('storage', error instanceof Error ? error.message : String(error))
      const status = failure.code === 'not-found' ? 404 : failure.code === 'storage' ? 500 : 400
      return errorResponse(failure.code, status, failure.detail)
    }
  }

  async function handleAggregate(): Promise<Response> {
    try {
      const body = await aggregate()
      return jsonResponse(body)
    } catch (error) {
      return errorResponse('storage', 500, error instanceof Error ? error.message : String(error))
    }
  }

  async function handleOAuthCallback(request: Request): Promise<Response> {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return htmlResponse(callbackPage({ ok: false, locale: 'en', code: 'oauth-token-failed', detail: 'invalid callback URL' }), 400)
    }
    const state = url.searchParams.get('state') ?? ''
    const pending = oauthFlows.get(state)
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
    for (const monitor of monitors.values()) monitor.stop()
    monitors.clear()
    oauthFlows.clear()
    cfFlows.clear()
    oauthStates.clear()
    invalidateCloudflareTokens()
    cloudflareRefresh = null
    aggregateCache = null
    aggregateInFlight = null
  }

  return {
    start,
    dispose,
    refreshHosts,
    invalidateAggregate,
    invalidateCloudflareTokens,
    handleHosts,
    handleAggregate,
    handleOAuthCallback,
  }
}
