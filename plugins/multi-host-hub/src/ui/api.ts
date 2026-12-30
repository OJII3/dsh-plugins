import { API_ROOT, ROUTE_PATHS } from '../protocol/routes.js'

export async function requestJson(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: any }> {
  const options: RequestInit = init === undefined ? {} : init
  const headers = Object.assign({ accept: 'application/json' }, options.headers === undefined ? {} : options.headers)
  const response = await fetch(`${API_ROOT}${path}`, { cache: 'no-store', ...options, headers })
  let data: unknown = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  return { ok: response.ok, status: response.status, data }
}

export async function postSessionAction(
  hostId: string,
  sessionId: string,
  action: 'prompt' | 'cancel' | 'markRead',
  extra?: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; data: any }> {
  return requestJson(ROUTE_PATHS.session, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostId, sessionId, action, ...(extra ?? {}) }),
  })
}
