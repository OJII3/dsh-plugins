import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { OAuthError } from '../oauth.js'
import { normalizeBaseUrl, normalizeDshToken, parseAuthToken, parseDshAuthInput } from '../remote.js'
import { HostError, HubError } from '../protocol/errors.js'
import { isRecord } from '../protocol/http.js'
import type {
  CallbackResult,
  CallbackText,
  Locale,
  NormalizedSession,
  OAuthFlow,
  OAuthState,
  ReadState,
  StoredPayload,
} from './types.js'

export { HubError, sessionFailureStatus } from '../protocol/errors.js'
export {
  errorResponse,
  isRecord,
  jsonResponse,
  normalizeConnectionId,
  normalizeHostId,
  normalizeSessionId,
} from '../protocol/http.js'

export function normalizeName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  if (name === '' || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) return null
  return name
}

export function normalizeOrigin(raw: unknown): { value: string } | { error: 'origin' } {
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

export function normalizeLocale(raw: unknown): Locale {
  if (typeof raw !== 'string') return 'en'
  const lower = raw.trim().toLowerCase()
  if (lower.startsWith('ja')) return 'ja'
  if (lower.startsWith('zh')) return 'zh'
  return 'en'
}

export function readPayload(record: unknown): StoredPayload | null {
  if (!isRecord(record) || record.kind !== 'grant' || !isRecord(record.payload)) return null
  const { name, url, dshToken, token, oauth, oauthPending, dshCookie } = record.payload
  return { name, url, dshToken, token, oauth, oauthPending, dshCookie }
}

export function normalizeDshCookie(raw: unknown): { cookie: string; expiresAt: number } | null {
  if (!isRecord(raw)) return null
  if (typeof raw.cookie !== 'string') return null
  const cookie = raw.cookie.trim()
  if (cookie === '' || cookie.length > 8192) return null
  if (/[\u0000-\u001f\u007f]/.test(cookie)) return null
  if (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt)) return null
  return { cookie, expiresAt: raw.expiresAt }
}

export function readAuthFields(payload: { dshToken: unknown; token: unknown }): { dshToken: string; url?: string } | { error: 'token' } {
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

export function resolveHostUrl(rawUrl: unknown, auth: { url?: string }): { value: string } | { error: 'url' } {
  if (auth.url !== undefined) return { value: auth.url }
  const stored = normalizeBaseUrl(rawUrl)
  if (!('error' in stored)) return stored
  if (typeof rawUrl === 'string') {
    const parsed = parseDshAuthInput(rawUrl)
    if (!('error' in parsed) && parsed.url !== undefined) return { value: parsed.url }
  }
  return { error: 'url' }
}

export function normalizeOAuthFlow(raw: unknown, hostId: string): { state: string; flow: OAuthFlow } | null {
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

export function normalizeOAuthState(raw: unknown): OAuthState | null {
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

export function snapshotOAuth(state: OAuthState): Record<string, unknown> {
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

export function readSaveDshToken(input: Record<string, any>): { value: string | null; url?: string } | { error: 'invalid-dsh-token' | 'invalid-token' } {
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

export function oauthHubError(error: unknown): HubError {
  if (error instanceof HubError) return error
  if (error instanceof OAuthError) return new HubError(error.code, error.detail)
  if (error instanceof HostError) return new HubError(error.code, error.detail)
  return new HubError('oauth-unavailable', error instanceof Error ? error.message : String(error))
}

export function normalizeSessionRow(row: unknown, hostId: string): NormalizedSession | null {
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

export function normalizeReadState(value: unknown): ReadState | null {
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

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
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

export function escapeHtml(value: unknown): string {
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

export function htmlResponse(html: string, status = 200): Response {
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

export function callbackPage(result: CallbackResult): string {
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

export function localeFromRequest(request: Request): Locale {
  return normalizeLocale(request.headers.get('accept-language') ?? '')
}
