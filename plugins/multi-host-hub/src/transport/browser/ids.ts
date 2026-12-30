/** Pure id virtualization and rewrite helpers for the browser transport router. */
import { VIRTUAL_SESSION_PREFIX, parseVirtualSessionId, virtualSessionId } from '../../virtual-session.js'
import type { ConnectionRpcFailure, ConnectionRpcResult } from '@deepseek-ai/dsh-client-connection'
import type { SessionFollowFrame, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/types'
import type {
  OfficeDocumentEvent,
  OfficeDocumentStatus,
  OfficeOpenProgress,
} from '@deepseek-ai/dsh-client-ui-office-frame-forwarding/types'
import type { SessionAutoResumeView } from '@deepseek-ai/dsh-session-auto-resume/types'
import type { JobFollowFrame, JobListFrame, JobView } from '@deepseek-ai/dsh-api-job-controller/types'
import type { SessionToolResultValue } from '@deepseek-ai/dsh-client-ui-trajectory/types'

export interface VirtualRef {
  hostId: string
  sessionId: string
}

export const ID_KEYS = [
  'sessionId',
  'agentId',
  'parentSessionId',
  'childSessionId',
  'parentSession',
  'workspaceFileScopeId',
  'workspaceId',
  'environmentId',
  'defaultEnvironmentId',
  'sessionIds',
  'archivedSessionIds',
  'pinnedSessionIds',
  'newlyArchivedSessionIds',
  'workspaceIds',
  'beforeWorkspaceId',
  'beforeSessionId',
  'childId',
  'documentId',
  'jobId',
  'runId',
] as const
const ID_KEY_SET: ReadonlySet<string> = new Set(ID_KEYS)

export function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const CONTENT_KEYS: ReadonlySet<string> = new Set([
  'content', 'text', 'arguments', 'data', 'meta', 'payload', 'records', 'chunks', 'output',
  'excerpt', 'message', 'reason', 'title', 'name', 'label', 'path', 'description',
  'toolResults', 'value', 'snippet', 'highlights', 'query', 'prompt', 'input', 'body',
  'cwd', 'assistantStream',
])

function isIdKey(key: string): boolean {
  return ID_KEY_SET.has(key) || /(?:Id|Ids)$/.test(key) || key === 'parentSession' || key === 'childId'
}

function isContentKey(key: string): boolean {
  return CONTENT_KEYS.has(key)
}

function collectVirtualRefsFromIdValue(value: unknown, out: VirtualRef[]): void {
  if (typeof value === 'string') {
    const parsed = parseVirtualSessionId(value)
    if (parsed !== null) out.push(parsed)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectVirtualRefsFromIdValue(item, out)
    return
  }
  if (!isRecord(value)) return
  for (const raw of Object.values(value)) collectVirtualRefsFromIdValue(raw, out)
}

export function collectVirtualRefs(value: unknown, out: VirtualRef[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectVirtualRefs(item, out)
    return
  }
  if (!isRecord(value)) return
  for (const [key, raw] of Object.entries(value)) {
    if (isIdKey(key)) collectVirtualRefsFromIdValue(raw, out)
    else if (isContentKey(key)) continue
    else collectVirtualRefs(raw, out)
  }
}

function rewriteVirtualToRawIdValue(value: unknown, hostId: string): any {
  if (typeof value === 'string') {
    const parsed = parseVirtualSessionId(value)
    return parsed !== null && parsed.hostId === hostId ? parsed.sessionId : value
  }
  if (Array.isArray(value)) return value.map(item => rewriteVirtualToRawIdValue(item, hostId))
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    out[key] = rewriteVirtualToRawIdValue(raw, hostId)
  }
  return out
}

export function rewriteVirtualToRaw(value: unknown, hostId: string): any {
  if (Array.isArray(value)) return value.map(item => rewriteVirtualToRaw(item, hostId))
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (isIdKey(key)) out[key] = rewriteVirtualToRawIdValue(raw, hostId)
    else if (isContentKey(key)) out[key] = raw
    else out[key] = rewriteVirtualToRaw(raw, hostId)
  }
  return out
}

export function toVirtualId(hostId: string, raw: string): string {
  if (raw === '' || raw.startsWith(VIRTUAL_SESSION_PREFIX)) return raw
  const virtual = virtualSessionId(hostId, raw)
  return virtual === '' ? raw : virtual
}

export function virtualizeStructured(value: unknown, hostId: string): unknown {
  if (Array.isArray(value)) return value.map(item => virtualizeStructured(item, hostId))
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (isContentKey(key)) {
      out[key] = raw
      continue
    }
    if (key === 'subagentCatalog') {
      if (Array.isArray(raw)) {
        out[key] = raw.map(entry => (isRecord(entry) && typeof entry.id === 'string'
          ? { ...entry, id: toVirtualId(hostId, entry.id) }
          : virtualizeStructured(entry, hostId)))
      } else {
        out[key] = virtualizeStructured(raw, hostId)
      }
      continue
    }
    if (isIdKey(key)) {
      if (typeof raw === 'string') out[key] = toVirtualId(hostId, raw)
      else if (Array.isArray(raw)) {
        out[key] = raw.map(item => (typeof item === 'string' ? toVirtualId(hostId, item) : virtualizeStructured(item, hostId)))
      } else {
        out[key] = virtualizeStructured(raw, hostId)
      }
      continue
    }
    out[key] = virtualizeStructured(raw, hostId)
  }
  return out
}

function virtualizeSessionWireHeader(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = { ...value }
  for (const key of ['id', 'sessionId', 'parentSession', 'parentSessionId', 'childSessionId', 'childId']) {
    if (typeof out[key] === 'string') out[key] = toVirtualId(hostId, out[key] as string)
  }
  return out
}

function virtualizeSessionEventEntry(value: unknown, hostId: string): unknown {
  if (!isRecord(value) || value.type !== 'event' || !isRecord(value.event)) return value
  const event = value.event
  if (event.type !== 'subagent/catalog' || !isRecord(event.data) || typeof event.data.childId !== 'string') return value
  return {
    ...value,
    event: {
      ...event,
      data: { ...event.data, childId: toVirtualId(hostId, event.data.childId) },
    },
  }
}

export function virtualizeProjectionBaseline(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = { ...value }
  if (isRecord(out.values)) out.values = virtualizeStructured(out.values, hostId)
  return out
}

function virtualizeSessionFollowSnapshot(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const snapshot = value as Extract<SessionFollowFrame, { type: 'snapshot' }>
  const out: Record<string, unknown> = { ...snapshot }
  if (isRecord(snapshot.header)) out.header = virtualizeSessionWireHeader(snapshot.header, hostId)
  if (Array.isArray(snapshot.records)) out.records = snapshot.records.map(record => virtualizeSessionEventEntry(record, hostId))
  if (isRecord(snapshot.projections)) out.projections = virtualizeProjectionBaseline(snapshot.projections, hostId)
  return out
}

function virtualizeSessionEventsPage(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = { ...value }
  if (Array.isArray(out.records)) out.records = out.records.map(record => virtualizeSessionEventEntry(record, hostId))
  return out
}

function virtualizeJobView(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const job = value as Partial<JobView>
  const out: Record<string, unknown> = { ...job }
  if (typeof job.id === 'string') out.id = toVirtualId(hostId, job.id)
  if (typeof job.owner === 'string') out.owner = toVirtualId(hostId, job.owner)
  return out
}

function virtualizeJobStreamValue(value: unknown, hostId: string): unknown {
  if (!isRecord(value)) return value
  const frame = value as Partial<JobListFrame> | Partial<JobFollowFrame>
  const out: Record<string, unknown> = { ...frame }
  if ('jobs' in frame && Array.isArray(frame.jobs)) out.jobs = frame.jobs.map(job => virtualizeJobView(job, hostId))
  if ('job' in frame && isRecord(frame.job)) out.job = virtualizeJobView(frame.job, hostId)
  return out
}

export function virtualizeStreamValue(value: unknown, hostId: string, endpoint = ''): unknown {
  if (endpoint.startsWith('job/')) return virtualizeJobStreamValue(value, hostId)
  if (endpoint.startsWith('officePreview/')) {
    const frame = value as OfficeOpenProgress | OfficeDocumentEvent | OfficeDocumentStatus
    return virtualizeStructured(frame, hostId)
  }
  if (endpoint.startsWith('toolResults/')) {
    const result = value as SessionToolResultValue
    return virtualizeStructured(result, hostId)
  }
  if (endpoint === 'sessionAutoResume/watch') {
    const view = value as SessionAutoResumeView
    return virtualizeStructured(view, hostId)
  }
  if (!isRecord(value) || typeof value.type !== 'string') return value
  if (value.type === 'snapshot') return virtualizeSessionFollowSnapshot(value, hostId)
  if (value.type === 'event') return virtualizeSessionEventEntry(value, hostId)
  return value
}

export function virtualizeRpcValue(endpoint: string, value: unknown, hostId: string): unknown {
  if (endpoint === 'session/events') return virtualizeSessionEventsPage(value, hostId)
  if (endpoint.startsWith('job/')) return virtualizeJobStreamValue(value, hostId)
  return virtualizeStructured(value, hostId)
}

export function normalizeRpcError(raw: unknown, fallbackCode: string, fallbackMessage: string): ConnectionRpcFailure {
  const record = isRecord(raw) ? raw : {}
  const code = typeof record.code === 'string' && record.code !== '' ? record.code : fallbackCode
  const message = typeof record.message === 'string' && record.message !== ''
    ? record.message
    : typeof record.detail === 'string' && record.detail !== ''
      ? record.detail
      : fallbackMessage
  const details = isRecord(record.details) ? record.details : {}
  return { code, message, details }
}

type RpcFailureResult = Extract<ConnectionRpcResult<unknown>, { ok: false }>

export function failureResult(code: string, message: string, details: Record<string, unknown> = {}): RpcFailureResult {
  return { ok: false, error: { code, message, details } }
}

export function virtualizeRpcError(
  error: ConnectionRpcFailure,
  hostId: string,
): ConnectionRpcFailure {
  return { ...error, details: virtualizeStructured(error.details, hostId) as Record<string, unknown> }
}

export function collectRemoteSessionItems(hosts: unknown[]): unknown[] {
  const items: unknown[] = []
  for (const host of hosts) {
    if (!isRecord(host) || typeof host.id !== 'string' || host.id === '' || !Array.isArray(host.items)) continue
    const hostItems: Record<string, unknown>[] = []
    for (const raw of host.items) {
      if (!isRecord(raw) || typeof raw.sessionId !== 'string' || raw.sessionId === '') continue
      const summary = raw as Partial<SessionSummary>
      hostItems.push(virtualizeStructured(summary, host.id) as Record<string, unknown>)
    }
    hostItems.sort((left, right) => {
      const l = typeof left.updatedAt === 'number' && Number.isFinite(left.updatedAt) ? left.updatedAt : 0
      const r = typeof right.updatedAt === 'number' && Number.isFinite(right.updatedAt) ? right.updatedAt : 0
      return r - l
    })
    items.push(...hostItems)
  }
  items.sort((left, right) => {
    const l = isRecord(left) && typeof left.updatedAt === 'number' && Number.isFinite(left.updatedAt) ? left.updatedAt : 0
    const r = isRecord(right) && typeof right.updatedAt === 'number' && Number.isFinite(right.updatedAt) ? right.updatedAt : 0
    return r - l
  })
  return items
}
