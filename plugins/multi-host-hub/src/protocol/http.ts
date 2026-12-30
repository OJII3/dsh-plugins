export function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeHostId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (raw === '' || raw.length > 200 || /[\u0000-\u001f\u007f]/.test(raw)) return null
  return raw
}

export function normalizeSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (raw === '' || raw.length > 256 || /[\u0000-\u001f\u007f]/.test(raw)) return null
  return raw
}

export function normalizeConnectionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (raw === '' || raw.length > 200 || /[\u0000-\u001f\u007f]/.test(raw)) return null
  return raw
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

export function errorResponse(code: string, status = 400, detail = ''): Response {
  return jsonResponse({ ok: false, error: { code, detail } }, status)
}
