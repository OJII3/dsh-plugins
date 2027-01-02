import { virtualSessionId } from '../protocol/ids.js'
import { API_ROOT, ROUTE_PATHS } from '../protocol/routes.js'

const HOST_PROJECT_LOOKUP_TIMEOUT_MS = 5000

function projectWorkspaceIdsFromBaseline(hostId: string, projectPath: string, frame: any): string[] | null {
  if (frame === null || typeof frame !== 'object' || frame.type !== 'item') return null
  const value = frame.value
  if (value === null || typeof value !== 'object' || value.type !== 'baseline') return null
  const baseline = value.value
  if (baseline === null || typeof baseline !== 'object' || !Array.isArray(baseline.items)) return null
  const ids: string[] = []
  for (const item of baseline.items) {
    if (item === null || typeof item !== 'object') continue
    if (typeof item.path !== 'string' || item.path !== projectPath) continue
    if (typeof item.workspaceId !== 'string' || item.workspaceId === '') continue
    const id = virtualSessionId(hostId, item.workspaceId)
    if (id === '' || ids.includes(id)) continue
    ids.push(id)
  }
  return ids
}

export async function fetchHostProjectWorkspaceIds(
  hostId: string,
  projectPath: string,
  signal?: AbortSignal,
): Promise<string[]> {
  if (typeof hostId !== 'string' || hostId === '' || typeof projectPath !== 'string' || projectPath === '') return []
  if (typeof fetch !== 'function') return []
  let controller: AbortController | null = null
  try {
    if (typeof AbortController === 'function') controller = new AbortController()
  } catch {
    controller = null
  }
  const combinedSignal = controller !== null ? controller.signal : signal
  let timer: ReturnType<typeof setTimeout> | null = null
  let onAbort: (() => void) | null = null
  let reader: any = null
  try {
    if (controller !== null) {
      timer = setTimeout(() => {
        try { controller?.abort() } catch {}
      }, HOST_PROJECT_LOOKUP_TIMEOUT_MS)
    }
    if (signal !== undefined && signal !== null) {
      if (signal.aborted) {
        try { controller?.abort() } catch {}
      } else if (typeof signal.addEventListener === 'function') {
        onAbort = () => {
          try { controller?.abort() } catch {}
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
    }
    const response = await fetch(`${API_ROOT}${ROUTE_PATHS.transportStream}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ hostId, endpoint: 'workspace/follow', args: {} }),
      cache: 'no-store',
      signal: combinedSignal,
    })
    if (response === null || response === undefined || !response.ok) return []
    const body = response.body
    if (body === null || body === undefined || typeof body.getReader !== 'function') return []
    reader = body.getReader()
    const decoder = typeof TextDecoder === 'function' ? new TextDecoder() : null
    let buffer = ''
    const consume = (line: string): string[] | null => {
      const trimmed = line.trim()
      if (trimmed === '') return null
      let frame: any
      try {
        frame = JSON.parse(trimmed)
      } catch {
        return null
      }
      return projectWorkspaceIdsFromBaseline(hostId, projectPath, frame)
    }
    while (true) {
      const chunk = await reader.read()
      if (chunk === null || chunk === undefined) break
      if (chunk.done === true) break
      const value = chunk.value
      if (decoder !== null) {
        buffer += typeof value === 'string' ? value : decoder.decode(value, { stream: true })
      } else if (typeof value === 'string') {
        buffer += value
      } else {
        return []
      }
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        const ids = consume(line)
        if (ids !== null) return ids
        newline = buffer.indexOf('\n')
      }
    }
    if (buffer !== '') {
      const ids = consume(buffer)
      if (ids !== null) return ids
    }
    return []
  } catch {
    return []
  } finally {
    if (timer !== null) clearTimeout(timer)
    if (onAbort !== null && signal !== undefined && signal !== null && typeof signal.removeEventListener === 'function') {
      try { signal.removeEventListener('abort', onAbort) } catch {}
    }
    if (controller !== null) {
      try { controller.abort() } catch {}
    }
    if (reader !== null) {
      try { await reader.cancel() } catch {}
    }
  }
}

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
