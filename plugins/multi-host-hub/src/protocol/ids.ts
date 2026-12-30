/** Shared virtual Session, synthetic event, and host id formats. */
export const VIRTUAL_SESSION_PREFIX = 'mhh:'

/** Host credential record id format. */
export const HOST_ID_PATTERN = /^host-[a-z0-9-]{1,80}$/

const INVALID_PART = /[\s\u0000-\u001f\u007f:]/

function validPart(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value !== '' && value.length <= maxLength && !INVALID_PART.test(value)
}

function validHostPart(value: unknown): value is string {
  return validPart(value, 200)
}

function validSessionPart(value: unknown): value is string {
  return validPart(value, 256)
}

/** Whether a value is a valid host credential record id. */
export function isHostId(value: unknown): value is string {
  return typeof value === 'string' && HOST_ID_PATTERN.test(value)
}

/** Build the virtual Session id for a remote host and Session, or `''` for unusable parts. */
export function virtualSessionId(hostId: string, sessionId: string): string {
  if (!validHostPart(hostId) || !validSessionPart(sessionId)) return ''
  return `${VIRTUAL_SESSION_PREFIX}${hostId}:${sessionId}`
}

/** Parse a virtual Session id; `null` for local or malformed ids. */
export function parseVirtualSessionId(id: unknown): { hostId: string; sessionId: string } | null {
  if (typeof id !== 'string' || !id.startsWith(VIRTUAL_SESSION_PREFIX)) return null
  const rest = id.slice(VIRTUAL_SESSION_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator <= 0) return null
  const hostId = rest.slice(0, separator)
  const sessionId = rest.slice(separator + 1)
  if (!validHostPart(hostId) || !validSessionPart(sessionId)) return null
  return { hostId, sessionId }
}

/** Build the synthetic event id for one remote event on a host. */
export function syntheticEventId(hostId: string, remoteEventId: string): string {
  return `${VIRTUAL_SESSION_PREFIX}${hostId}:${remoteEventId}`
}
