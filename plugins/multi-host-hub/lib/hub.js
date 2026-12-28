/**
 * Host-side multi-host hub: persists host entries in the credentials store,
 * keeps one notification stream per host, authenticates to hosts behind
 * Cloudflare Access through Managed OAuth, and aggregates Session lists and
 * unread read-state notifications for the browse page.
 */
import { randomUUID } from 'node:crypto'
import {
  HostError,
  connectApi,
  followSessionStatus,
  listSessions,
  normalizeBaseUrl,
  normalizeDshToken,
  parseAuthToken,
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

/** Credential-record scope owned by this plugin. */
export const SCOPE = 'multi-host-hub'

const MAX_OUTPUT_SESSIONS = 500
const MAX_READ_RECORDS = 2000
const AGGREGATE_CACHE_MS = 1500
const MAX_REQUEST_BYTES = 16384
const OAUTH_FLOW_TTL_MS = 10 * 60 * 1000
const OAUTH_REFRESH_MARGIN_MS = 60 * 1000
const MAX_PENDING_FLOWS = 50
const OAUTH_CALLBACK_PATH = '/api/multi-host-hub/oauth/callback'

/** Localized failure carrying a stable code for host mutations and requests. */
export class HubError extends Error {
  /**
   * @param {string} code - stable error code (`invalid-name`, `invalid-url`, `invalid-dsh-token`, `invalid-id`, `not-found`, `bad-request`, `too-large`, `storage`, OAuth codes).
   * @param {string} [detail] - technical detail.
   */
  constructor(code, detail = '') {
    super(detail === '' ? code : `${code}: ${detail}`)
    this.name = 'HubError'
    this.code = code
    this.detail = detail
  }
}

/**
 * Test whether a wire value is a plain object.
 * @param {unknown} value - value to inspect.
 * @returns {value is Record<string, any>} whether it is a non-array object.
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate and trim a host display name.
 * @param {unknown} raw - user-supplied name.
 * @returns {string | null} normalized name, or null when invalid.
 */
function normalizeName(raw) {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  if (name === '' || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) return null
  return name
}

/**
 * Validate the browser origin that will receive the OAuth callback.
 * @param {unknown} raw - user-supplied origin.
 * @returns {{value: string} | {error: 'origin'}} normalized origin or failure.
 */
function normalizeOrigin(raw) {
  if (typeof raw !== 'string') return { error: 'origin' }
  const text = raw.trim()
  if (text === '' || text.length > 512) return { error: 'origin' }
  let url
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

/**
 * Normalize a UI language tag to one of the dictionaries this plugin ships.
 * @param {unknown} raw - language tag from the client or request header.
 * @returns {'en' | 'ja' | 'zh'} callback-page language.
 */
function normalizeLocale(raw) {
  if (typeof raw !== 'string') return 'en'
  const lower = raw.trim().toLowerCase()
  if (lower.startsWith('ja')) return 'ja'
  if (lower.startsWith('zh')) return 'zh'
  return 'en'
}

/**
 * Read the stored host payload fields from a credential record.
 * @param {unknown} record - credential record.
 * @returns {{name: unknown, url: unknown, dshToken: unknown, token: unknown, oauth: unknown} | null} payload fields when the record is ours.
 */
function readPayload(record) {
  if (!isRecord(record) || record.kind !== 'grant' || !isRecord(record.payload)) return null
  const { name, url, dshToken, token, oauth } = record.payload
  return { name, url, dshToken, token, oauth }
}

/**
 * Read host credentials from a stored payload, accepting both the current
 * `dshToken` field and the legacy combined `token` field.
 * @param {{dshToken: unknown, token: unknown}} payload - stored payload fields.
 * @returns {{dshToken: string} | {error: 'token'}} normalized credentials.
 */
function readAuthFields(payload) {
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

/**
 * Read an OAuth state from stored credentials. A record may keep client
 * registration details after its tokens become invalid.
 * @param {unknown} raw - stored OAuth payload.
 * @returns {object | null} normalized OAuth state, or null when unusable.
 */
function normalizeOAuthState(raw) {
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

/**
 * Project the persistable OAuth fields from a live OAuth state.
 * @param {object} state - live OAuth state.
 * @returns {object} credential payload object.
 */
function snapshotOAuth(state) {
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

/**
 * Read the DSH launch token from a save request. Both the split `dshToken`
 * field and the legacy `token` field are accepted; an empty value keeps the
 * stored token on edit.
 * @param {Record<string, any>} input - save request body.
 * @returns {{value: string | null} | {error: 'invalid-dsh-token' | 'invalid-token'}} token update.
 */
function readSaveDshToken(input) {
  if (input.dshToken !== undefined) {
    if (typeof input.dshToken !== 'string') return { error: 'invalid-dsh-token' }
    const text = input.dshToken.trim()
    if (text === '') return { value: null }
    const normalized = normalizeDshToken(text)
    if ('error' in normalized) return { error: 'invalid-dsh-token' }
    return { value: normalized.value }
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

/**
 * Map an OAuth helper failure to the hub error type.
 * @param {unknown} error - failed operation.
 * @returns {HubError} stable hub failure.
 */
function oauthHubError(error) {
  if (error instanceof HubError) return error
  if (error instanceof OAuthError) return new HubError(error.code, error.detail)
  if (error instanceof HostError) return new HubError(error.code, error.detail)
  return new HubError('oauth-unavailable', error instanceof Error ? error.message : String(error))
}

/**
 * Normalize one remote Session list row; reject rows that carry no usable identity.
 * @param {unknown} row - remote SessionSummary.
 * @param {string} hostId - owning host identity.
 * @returns {object | null} normalized row.
 */
function normalizeSessionRow(row, hostId) {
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

/**
 * Normalize one Host read-state record.
 * @param {unknown} value - SessionReadState from the status stream.
 * @returns {{sessionId: string, completedTurn: number, failed: boolean, readTurn: number, manualUnread: boolean} | null} normalized state.
 */
function normalizeReadState(value) {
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

/**
 * Wait for a delay, or finish early when the signal aborts.
 * @param {number} ms - delay in milliseconds.
 * @param {AbortSignal} signal - lifetime signal.
 * @returns {Promise<void>} resolves when the delay elapses or the signal aborts.
 */
function sleep(ms, signal) {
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

/**
 * Build one JSON response.
 * @param {unknown} body - JSON-serializable body.
 * @param {number} [status] - HTTP status.
 * @returns {Response} response with no-store caching.
 */
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/**
 * Build one failure response carrying a stable code.
 * @param {string} code - stable error code.
 * @param {number} [status] - HTTP status.
 * @param {string} [detail] - technical detail.
 * @returns {Response} failure response.
 */
function errorResponse(code, status = 400, detail = '') {
  return jsonResponse({ ok: false, error: { code, detail } }, status)
}

/**
 * Escape a string for insertion into HTML text or attributes.
 * @param {unknown} value - text to escape.
 * @returns {string} escaped text.
 */
function escapeHtml(value) {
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

/**
 * Build one HTML response for the Cloudflare Access callback popup.
 * @param {string} html - complete HTML document.
 * @param {number} [status] - HTTP status.
 * @returns {Response} HTML response with no-store caching.
 */
function htmlResponse(html, status = 200) {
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

const CALLBACK_TEXT = {
  en: {
    okTitle: 'Cloudflare Access connected',
    okBody: 'You can close this tab and return to the Multi-host hub.',
    errorTitle: 'Cloudflare Access sign-in failed',
    errorBody: 'Return to the Multi-host hub and try again.',
    reasons: {
      'oauth-expired': 'The sign-in session expired. Start the sign-in again from the hub.',
      'oauth-denied': 'Cloudflare Access denied the sign-in.',
      'oauth-unavailable': 'Managed OAuth is not available for this host. Enable it in the host Access application with the cf CLI (see the README).',
      'oauth-registration-failed': 'Client registration failed. Allow the hub callback URL as a redirect URI in the host Access application with the cf CLI (see the README).',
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
      'oauth-unavailable': 'このホストでは Managed OAuth を利用できません。cf CLI でホストの Access アプリの Managed OAuth を有効にしてください（手順は README を参照）。',
      'oauth-registration-failed': 'クライアント登録に失敗しました。cf CLI でホストの Access アプリのリダイレクト URI にハブのコールバック URL を追加してください（手順は README を参照）。',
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
      'oauth-unavailable': '此主机无法使用 Managed OAuth。请用 cf CLI 在主机的 Access 应用中启用 Managed OAuth（步骤见 README）。',
      'oauth-registration-failed': '客户端注册失败。请用 cf CLI 在主机的 Access 应用中允许多主机中心的回调 URL 作为重定向 URI（步骤见 README）。',
      'oauth-token-failed': '无法用授权码换取令牌。',
      'not-found': '登录完成前主机已被移除。',
    },
  },
}

/**
 * Render the self-closing Cloudflare Access callback page.
 * @param {{ok: boolean, locale: 'en'|'ja'|'zh', hostId?: string|null, hostName?: string|null, code?: string, detail?: string}} result - callback outcome.
 * @returns {string} HTML document.
 */
function callbackPage(result) {
  const text = CALLBACK_TEXT[result.locale] ?? CALLBACK_TEXT.en
  const ok = result.ok === true
  const title = ok ? text.okTitle : text.errorTitle
  const body = ok ? text.okBody : text.errorBody
  const reason = ok ? '' : (text.reasons[result.code] ?? '')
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

/**
 * Render the callback page language from a request's Accept-Language header.
 * @param {Request} request - callback request.
 * @returns {'en'|'ja'|'zh'} selected language.
 */
function localeFromRequest(request) {
  return normalizeLocale(request.headers.get('accept-language') ?? '')
}

/**
 * Create the hub runtime shared by the routes and lifecycle effects.
 * @param {object} deps - injected services.
 * @param {object} deps.credentials - DSH credentials service (`listRecords`, `readRecord`, `modifyRecord`, `deleteRecord`).
 * @param {{warn: (...args: unknown[]) => void}} [deps.logger] - logger for contained failures.
 * @param {typeof fetch} [deps.fetchImpl] - fetch implementation for tests.
 * @param {() => number} [deps.now] - clock for tests.
 * @returns {object} hub runtime.
 */
export function createHub({ credentials, logger = console, fetchImpl = fetch, now = () => Date.now() }) {
  if (credentials === undefined || credentials === null) {
    throw new Error('multi-host-hub: credentials service is required')
  }
  const warn = (message) => {
    try {
      logger.warn(`multi-host-hub: ${message}`)
    } catch {
      // Logging must never change request outcomes.
    }
  }
  /** @type {{id: string, name: string, url: string, dshToken: string}[]} */
  let hosts = []
  /** @type {Map<string, object>} */
  const monitors = new Map()
  /** @type {Map<string, object>} */
  const oauthStates = new Map()
  /** @type {Map<string, object>} */
  const oauthFlows = new Map()
  let disposed = false
  let reconcileChain = Promise.resolve()
  /** @type {{at: number, body: object} | null} */
  let aggregateCache = null
  let aggregateInFlight = null

  /**
   * Sync one host's OAuth state from stored credentials when no live state exists.
   * @param {string} id - host identity.
   * @param {unknown} rawOAuth - stored OAuth payload.
   * @param {string} hostUrl - normalized host URL.
   */
  function syncOAuthState(id, rawOAuth, hostUrl) {
    const existing = oauthStates.get(id)
    if (existing !== undefined) {
      if (existing.resource !== new URL(hostUrl).origin) oauthStates.delete(id)
      return
    }
    const state = normalizeOAuthState(rawOAuth)
    if (state !== null) oauthStates.set(id, state)
  }

  /**
   * Load host entries from the credentials store, skipping malformed records.
   * @returns {Promise<object[]>} valid hosts ordered by display name.
   */
  async function loadHosts() {
    const entries = await credentials.listRecords()
    const result = []
    for (const entry of entries) {
      const key = typeof entry?.key === 'string' ? entry.key : ''
      if (!key.startsWith(`${SCOPE}/`)) continue
      const id = key.slice(SCOPE.length + 1)
      let record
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

  /**
   * Mark one monitor as needing an OAuth token refresh on its next attempt.
   * @param {object} monitor - owning monitor.
   */
  function markAccessRefresh(monitor) {
    monitor.forceAccess = true
  }

  /**
   * Start one monitor's notification stream loop.
   * @param {{id: string, url: string, dshToken: string}} host - host settings the monitor reads.
   * @returns {object} monitor handle.
   */
  function startMonitor(host) {
    const controller = new AbortController()
    const monitor = {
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

  /**
   * Apply one host read-state item from the status stream.
   * @param {object} monitor - owning monitor.
   * @param {unknown} value - stream item.
   */
  function applyStatusItem(monitor, value) {
    if (!isRecord(value)) return
    if (value.type === 'baseline') {
      const next = new Map()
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
        if (!oldest.done) monitor.records.delete(oldest.value)
      }
      monitor.notifications = 'ok'
      monitor.notificationsError = null
    }
  }

  /**
   * Keep one host's notification stream connected with capped backoff.
   * @param {object} monitor - monitor to run.
   * @returns {Promise<void>} resolves when the monitor stops.
   */
  async function runStatusMonitor(monitor) {
    let attempt = 0
    while (!monitor.stopped) {
      let stream = null
      try {
        const forceAccess = monitor.forceAccess === true
        monitor.forceAccess = false
        const auth = await authFor(monitor.host, monitor.abort, forceAccess)
        const connection = await connectApi(monitor.host.url, auth, monitor.abort, fetchImpl)
        if (monitor.stopped) break
        stream = await followSessionStatus(monitor.host.url, auth, connection.cookie, monitor.abort)
        monitor.stream = stream
        let resolveDone
        const done = new Promise((resolve) => { resolveDone = resolve })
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

  /**
   * Refresh the OAuth access token of one host, sharing concurrent refreshes.
   * @param {{id: string}} host - host metadata.
   * @param {object} state - live OAuth state.
   * @param {AbortSignal} signal - operation cancellation.
   * @returns {Promise<string>} fresh access token.
   */
  async function refreshOAuth(host, state, signal) {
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

  /**
   * Resolve the current request credentials for one host, refreshing its
   * Cloudflare Access token when needed.
   * @param {{id: string, dshToken: string}} host - host settings.
   * @param {AbortSignal|undefined} signal - operation cancellation.
   * @param {boolean} [forceAccess] - refresh the Access token even if it appears valid.
   * @returns {Promise<{dshToken: string, accessToken: string}>} current credentials.
   */
  async function authFor(host, signal, forceAccess = false) {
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

  /**
   * Persist one host's current OAuth state in its credential record.
   * @param {string} hostId - host identity.
   * @param {object} state - live OAuth state.
   * @returns {Promise<void>} resolves after the write attempt.
   */
  async function persistOAuth(hostId, state) {
    try {
      await credentials.modifyRecord(`${SCOPE}/${hostId}`, async (current) => {
        if (current === undefined || !isRecord(current.payload)) return undefined
        return { ...current, payload: { ...current.payload, oauth: snapshotOAuth(state) } }
      })
    } catch (error) {
      warn(`could not store OAuth tokens for ${hostId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Read or exchange the cached DSH HTTP API cookie of one monitor.
   * @param {object} monitor - owning monitor.
   * @param {{dshToken: string, accessToken: string}} auth - current credentials.
   * @param {AbortSignal} signal - operation cancellation.
   * @returns {Promise<string>} cookie header value.
   */
  async function cookieFor(monitor, auth, signal) {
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

  /**
   * Fetch one monitor's Session list, refreshing rejected DSH cookies and
   * Cloudflare Access tokens once each when the host rejects them.
   * @param {object} monitor - owning monitor.
   * @param {AbortSignal} signal - operation cancellation.
   * @returns {Promise<unknown[]>} raw Session list rows.
   */
  async function sessionsFor(monitor, signal) {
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

  /**
   * Reconcile monitors with the credentials store and publish the new host list.
   * @param {object[]} next - loaded hosts.
   */
  function applyHosts(next) {
    const desired = new Map(next.map(host => [host.id, host]))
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

  /**
   * Reload host entries and reconcile running monitors.
   * @returns {Promise<void>} resolves when reconciliation finishes.
   */
  function refreshHosts() {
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

  /** Drop the cached aggregate so the next read reflects host changes. */
  function invalidateAggregate() {
    aggregateCache = null
  }

  /**
   * Aggregate Session lists and unread notifications from every configured host.
   * @returns {Promise<object>} aggregate snapshot.
   */
  async function computeAggregate() {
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
    const sessions = []
    const notifications = []
    const hostViews = []
    for (const { host, rows, error } of entries) {
      const monitor = monitors.get(host.id)
      const normalized = []
      for (const row of rows) {
        const item = normalizeSessionRow(row, host.id)
        if (item !== null) normalized.push(item)
      }
      const byId = new Map(normalized.map(item => [item.sessionId, item]))
      const states = monitor?.records ?? new Map()
      for (const item of normalized) {
        const state = states.get(item.sessionId)
        if (state === undefined) continue
        const unread = state.manualUnread || state.completedTurn > state.readTurn
        item.unread = unread
        item.failed = unread && state.failed
      }
      const visible = normalized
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

  /**
   * Read the cached or freshly computed aggregate.
   * @returns {Promise<object>} aggregate snapshot.
   */
  async function aggregate() {
    const cached = aggregateCache
    if (cached !== null && now() - cached.at < AGGREGATE_CACHE_MS) return cached.body
    if (aggregateInFlight !== null) return aggregateInFlight
    const pending = computeAggregate()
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

  /**
   * Validate and save one host entry in the credentials store.
   * @param {object} input - `{id?, name, url, dshToken?, token?}`; the legacy combined `token` field is still accepted.
   * @returns {Promise<{id: string, name: string, url: string}>} saved host metadata.
   */
  async function saveHost(input) {
    const name = normalizeName(input.name)
    if (name === null) throw new HubError('invalid-name')
    const url = normalizeBaseUrl(input.url)
    if ('error' in url) throw new HubError('invalid-url')
    const creating = input.id === undefined
    const id = creating ? `host-${randomUUID()}` : String(input.id)
    if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError('invalid-id')
    const token = readSaveDshToken(input)
    if ('error' in token) throw new HubError(token.error)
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
        const payload = { ...current.payload, name, url: url.value, dshToken: nextDsh }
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
    }
    invalidateAggregate()
    await refreshHosts()
    return { id, name, url: url.value }
  }

  /**
   * Remove one host entry and stop its monitor.
   * @param {unknown} rawId - host identity.
   * @returns {Promise<void>} resolves after the record is removed.
   */
  async function deleteHost(rawId) {
    const id = typeof rawId === 'string' ? rawId : ''
    if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError('invalid-id')
    const key = `${SCOPE}/${id}`
    let current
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

  /**
   * Begin a Cloudflare Access Managed OAuth authorization for one host.
   * @param {Record<string, any>} input - `{id, origin, locale?}`.
   * @returns {Promise<{authorizeUrl: string, redirectUri: string}>} browser authorization target.
   */
  async function startOAuth(input) {
    const id = typeof input.id === 'string' ? input.id : ''
    if (!/^host-[a-z0-9-]{1,80}$/.test(id)) throw new HubError('invalid-id')
    const origin = normalizeOrigin(input.origin)
    if ('error' in origin) throw new HubError('invalid-origin')
    await refreshHosts()
    const host = hosts.find(entry => entry.id === id)
    if (host === undefined) throw new HubError('not-found')
    const redirectUri = `${origin.value}${OAUTH_CALLBACK_PATH}`
    const signal = AbortSignal.timeout(25000)
    let metadata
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
      if (oldest.done) break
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

  /**
   * Finish one Cloudflare Access authorization and store its OAuth tokens.
   * @param {{state: string, code: string, error: string, errorDescription: string}} params - callback parameters.
   * @returns {Promise<{hostId: string, hostName: string}>} authenticated host identity.
   */
  async function completeOAuth(params) {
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
    let tokens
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
    const oauth = {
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

  /**
   * Handle GET and POST on the hosts route.
   * @param {Request} request - authenticated owner request.
   * @returns {Promise<Response>} JSON response.
   */
  async function handleHosts(request) {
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
    let text
    try {
      text = await request.text()
    } catch {
      return errorResponse('bad-request', 400)
    }
    if (text.length > MAX_REQUEST_BYTES) return errorResponse('too-large', 413)
    let input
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

  /**
   * Handle GET on the aggregate route.
   * @returns {Promise<Response>} JSON aggregate.
   */
  async function handleAggregate() {
    try {
      const body = await aggregate()
      return jsonResponse(body)
    } catch (error) {
      return errorResponse('storage', 500, error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * Handle the Cloudflare Access OAuth redirect and return the callback page.
   * @param {Request} request - browser redirect request.
   * @returns {Promise<Response>} HTML completion page.
   */
  async function handleOAuthCallback(request) {
    let url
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

  /** Load hosts on activation. */
  async function start() {
    await refreshHosts()
  }

  /** Stop every monitor and refuse further work; routes unregister separately. */
  function dispose() {
    if (disposed) return
    disposed = true
    for (const monitor of monitors.values()) monitor.stop()
    monitors.clear()
    oauthFlows.clear()
    oauthStates.clear()
    aggregateCache = null
    aggregateInFlight = null
  }

  return {
    start,
    dispose,
    refreshHosts,
    invalidateAggregate,
    handleHosts,
    handleAggregate,
    handleOAuthCallback,
  }
}
