/**
 * Pure helpers for the project-model-memory plugin. Kept free of DSH package
 * imports so the bundle stays dependency-free; the plugin consumes the DSH
 * services through `ctx`.
 */
import { Buffer } from 'node:buffer'

export interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface SessionMemoryState {
  selection: ModelSelection | null
  requested: boolean
  started: boolean
}

export interface AppliedRecord {
  workspaceId: string
  selection: ModelSelection
}

export interface ValidationSchema<T> {
  parse(value: unknown): T
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: Error }
}

/** Storage domain name; must match the storage layer's unit-name rule. */
export const DOMAIN_NAME = 'project_model_memory'
/** Table keyed by encoded workspace id. */
export const WORKSPACE_TABLE_NAME = 'workspaces'
/** Table keyed by encoded session id recording the selection this plugin applied. */
export const APPLIED_TABLE_NAME = 'applied_sessions'
/** The Workspace registry owns the `workspace` domain and its `workspaces` table. */
export const WORKSPACE_DOMAIN = 'workspace'
export const WORKSPACE_TABLE = 'workspaces'
/** Host-only session projection key used to tell whether a session is still unused. */
export const USED_PROJECTION_KEY = 'projectModelMemoryUsed'

/**
 * Encode an arbitrary id as a path-safe storage key. The storage layer's
 * per-record layout requires keys matching `[a-zA-Z0-9_-]+`, while Session ids
 * are unvalidated branded strings.
 */
export function storageKey(id: string): string {
  return Buffer.from(String(id), 'utf8').toString('base64url')
}

/**
 * Normalize one untrusted model selection from an event, a request header, or
 * stored data. Absent or malformed fields are rejected so a bad value never
 * reaches the Agent model selection.
 */
export function normalizeSelection(value: unknown): ModelSelection | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const { provider, model, reasoningEffort } = record
  if (typeof provider !== 'string' || provider.length === 0) return undefined
  if (typeof model !== 'string' || model.length === 0) return undefined
  if (reasoningEffort !== undefined
    && (typeof reasoningEffort !== 'string' || reasoningEffort.length === 0)) return undefined
  return reasoningEffort === undefined
    ? { provider, model }
    : { provider, model, reasoningEffort }
}

/**
 * Compare two selections exactly, treating an absent reasoning effort as its
 * own value (the Agent model selection contract).
 */
export function sameSelection(
  left: ModelSelection | null | undefined,
  right: ModelSelection | null | undefined,
): boolean {
  if (left === null || left === undefined || right === null || right === undefined) return false
  return left.provider === right.provider
    && left.model === right.model
    && left.reasoningEffort === right.reasoningEffort
}

/**
 * Extract a model selection from a `request/header` event, omitting a
 * reasoning effort the adapter defaulted (mirroring the Agent's own selection
 * projection, so a defaulted effort is never pinned as a choice).
 */
function selectionFromRequestHeader(data: unknown): ModelSelection | undefined {
  if (data === null || typeof data !== 'object') return undefined
  const header = (data as { header?: unknown }).header
  if (header === null || typeof header !== 'object') return undefined
  const headerRecord = header as { config?: unknown; adapterDefaults?: unknown }
  const config = headerRecord.config
  if (config === null || typeof config !== 'object') return undefined
  const configRecord = config as { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
  const defaults = headerRecord.adapterDefaults
  const defaultedEffort = defaults !== null && typeof defaults === 'object'
    && (defaults as { reasoningEffort?: unknown }).reasoningEffort === true
  return normalizeSelection({
    provider: configRecord.provider,
    model: configRecord.model,
    reasoningEffort: defaultedEffort ? undefined : configRecord.reasoningEffort,
  })
}

/**
 * Extract the selection a session event records. Other event types are
 * ignored cheaply so the session-wide listener stays cheap.
 */
export function selectionFromSessionEvent(event: unknown): ModelSelection | undefined {
  if (event === null || typeof event !== 'object') return undefined
  const record = event as { type?: unknown; data?: unknown }
  if (record.type === 'model/selection') return normalizeSelection(record.data)
  if (record.type === 'request/header') return selectionFromRequestHeader(record.data)
  return undefined
}

/**
 * Key one catalog membership check by provider and model.
 */
export function catalogKey(selection: ModelSelection): string {
  return `${selection.provider}\u0000${selection.model}`
}

/**
 * Build a schema object compatible with the runtime's Zod usage (`parse`) and
 * Zod's `safeParse` shape.
 */
function makeSchema<T>(validate: (value: unknown) => T): ValidationSchema<T> {
  const schema: ValidationSchema<T> = {
    safeParse(value) {
      try {
        return { success: true, data: validate(value) }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error : schemaError(String(error)),
        }
      }
    },
    parse(value) {
      const result = schema.safeParse(value)
      if (!result.success) throw result.error
      return result.data
    },
  }
  return schema
}

/**
 * Build a validation error carrying a Zod-like `issues` array.
 */
function schemaError(message: string): Error & { issues: Array<{ message: string; path: unknown[] }> } {
  const error = new Error(message) as Error & { issues: Array<{ message: string; path: unknown[] }> }
  error.name = 'SchemaError'
  error.issues = [{ message, path: [] }]
  return error
}

/**
 * Validate one stored selection record at the storage-domain boundary.
 */
export const SELECTION_VALUE_SCHEMA: ValidationSchema<ModelSelection> = makeSchema((value) => {
  const selection = normalizeSelection(value)
  if (selection === undefined) throw schemaError('invalid model selection record')
  return selection
})

/**
 * Normalize one stored plugin-applied record.
 */
export function normalizeAppliedRecord(value: unknown): AppliedRecord | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as { workspaceId?: unknown; selection?: unknown }
  if (typeof record.workspaceId !== 'string' || record.workspaceId.length === 0) return undefined
  const selection = normalizeSelection(record.selection)
  if (selection === undefined) return undefined
  return { workspaceId: record.workspaceId, selection }
}

/**
 * Validate one stored plugin-applied record at the storage-domain boundary.
 */
export const APPLIED_RECORD_SCHEMA: ValidationSchema<AppliedRecord> = makeSchema((value) => {
  const record = normalizeAppliedRecord(value)
  if (record === undefined) throw schemaError('invalid applied model record')
  return record
})

/**
 * Domain declaration passed to `ctx.storageDomain.open`. Constructed directly
 * instead of importing `defineDomain` so the bundle needs no dependencies; the
 * runtime contract is name, version, layout, and table schemas. Records are
 * individually disposable derived data, so the per-record layout makes
 * `backup-and-skip` effective.
 */
export const DOMAIN_SPEC = {
  name: DOMAIN_NAME,
  version: 1,
  layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  tables: {
    [WORKSPACE_TABLE_NAME]: { valueSchema: SELECTION_VALUE_SCHEMA },
    [APPLIED_TABLE_NAME]: { valueSchema: APPLIED_RECORD_SCHEMA },
  },
}

/**
 * Validate the plugin's host-only projection state at the persisted-cache
 * boundary.
 */
export const USED_STATE_SCHEMA: ValidationSchema<SessionMemoryState> = makeSchema((value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw schemaError('invalid project-model-memory state')
  }
  const record = value as { selection?: unknown; requested?: unknown; started?: unknown }
  if (typeof record.requested !== 'boolean' || typeof record.started !== 'boolean') {
    throw schemaError('invalid project-model-memory state')
  }
  let selection: ModelSelection | null = null
  if (record.selection !== null && record.selection !== undefined) {
    const normalized = normalizeSelection(record.selection)
    if (normalized === undefined) throw schemaError('invalid project-model-memory state')
    selection = normalized
  }
  return { selection, requested: record.requested, started: record.started }
})

/**
 * Host-only projection folding the latest explicit model choice, whether a
 * model request was recorded, and whether a turn ever started. It lets the
 * plugin distinguish unused sessions, plugin-applied choices on blank
 * sessions, and sessions that are no longer safe to change.
 */
export const USED_PROJECTION_DEFINITION = {
  key: USED_PROJECTION_KEY,
  stateVersion: 2,
  stateSchema: USED_STATE_SCHEMA,
  init(): SessionMemoryState {
    return { selection: null, requested: false, started: false }
  },
  /**
   * Same reference when the event is ignored.
   */
  apply(state: SessionMemoryState, event: unknown): SessionMemoryState {
    if (event === null || typeof event !== 'object') return state
    const record = event as { type?: unknown; data?: unknown }
    if (record.type === 'model/selection') {
      const selection = normalizeSelection(record.data)
      if (selection === undefined) return state
      if (state.selection !== null && sameSelection(state.selection, selection)) return state
      return { ...state, selection }
    }
    if (record.type === 'request/header') {
      return state.requested ? state : { ...state, requested: true }
    }
    if (record.type === 'turn/start') {
      return state.started ? state : { ...state, started: true }
    }
    return state
  },
}

/**
 * Whether a projection state describes an unused session.
 */
export function isUnusedState(state: unknown): boolean {
  if (state === null || typeof state !== 'object') return false
  const record = state as { selection?: unknown; requested?: unknown; started?: unknown }
  return record.selection === null
    && record.requested === false
    && record.started === false
}

/**
 * Whether a session recorded an explicit model choice.
 */
export function hasRecordedSelection(state: unknown): boolean {
  if (state === null || typeof state !== 'object') return false
  const record = state as { selection?: unknown }
  return record.selection !== null && record.selection !== undefined
}

/**
 * Whether the latest recorded choice equals one selection.
 */
export function selectionMatchesState(
  state: unknown,
  selection: ModelSelection | null | undefined,
): boolean {
  if (state === null || typeof state !== 'object') return false
  const recorded = (state as { selection?: ModelSelection | null }).selection
  return recorded !== null && recorded !== undefined && sameSelection(recorded, selection)
}

/**
 * Whether a session is a blank session whose only choice is the selection this
 * plugin applied. Such a session may be updated to the workspace's newer
 * remembered model when it is reused or resumed.
 */
export function isReplaceableAppliedState(
  state: unknown,
  appliedSelection: ModelSelection | null | undefined,
): boolean {
  if (state === null || typeof state !== 'object') return false
  const record = state as { selection?: ModelSelection | null; requested?: unknown; started?: unknown }
  if (record.started !== false || record.requested !== false) return false
  if (record.selection === null || record.selection === undefined) return false
  if (appliedSelection === null || appliedSelection === undefined) return false
  return sameSelection(record.selection, appliedSelection)
}

/**
 * Whether the session's latest choice is one this plugin applied.
 */
export function isPluginAppliedSelection(
  state: unknown,
  appliedSelection: ModelSelection | null | undefined,
): boolean {
  if (state === null || typeof state !== 'object') return false
  const recorded = (state as { selection?: ModelSelection | null }).selection
  if (recorded === null || recorded === undefined) return false
  if (appliedSelection === null || appliedSelection === undefined) return false
  return sameSelection(recorded, appliedSelection)
}

/**
 * Policy for `agent/created`: fresh sessions and history-less resumes may
 * inherit the workspace model; used sessions and clear/compact lifecycles may
 * not be overwritten.
 */
export function canApplyOnCreated(source: unknown, eligible: boolean): boolean {
  if (!eligible) return false
  return source === 'startup' || source === 'resume'
}

/**
 * Extract a newly written workspace record from a `domain/changed` payload.
 */
export function workspacePutFromChange(
  change: unknown,
): { workspaceId: string; sessionIds: string[] } | undefined {
  if (change === null || typeof change !== 'object') return undefined
  const record = change as {
    domain?: unknown
    table?: unknown
    operation?: unknown
    key?: unknown
    value?: unknown
  }
  if (record.domain !== WORKSPACE_DOMAIN || record.table !== WORKSPACE_TABLE || record.operation !== 'put') return undefined
  if (typeof record.key !== 'string' || record.key.length === 0) return undefined
  const value = record.value
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const rawIds = (value as { sessionIds?: unknown }).sessionIds
  const sessionIds = Array.isArray(rawIds) ? rawIds.filter((id): id is string => typeof id === 'string') : []
  return { workspaceId: record.key, sessionIds }
}

/**
 * Extract the deleted workspace id from a `domain/changed` payload.
 */
export function workspaceDeleteFromChange(change: unknown): string | undefined {
  if (change === null || typeof change !== 'object') return undefined
  const record = change as { domain?: unknown; table?: unknown; operation?: unknown; key?: unknown }
  if (record.domain !== WORKSPACE_DOMAIN || record.table !== WORKSPACE_TABLE || record.operation !== 'deleted') return undefined
  if (typeof record.key !== 'string' || record.key.length === 0) return undefined
  return record.key
}

/**
 * Extract deleted session ids from a `workspace/session-deleted` payload.
 */
export function deletedSessionIds(request: unknown): string[] {
  if (request === null || typeof request !== 'object') return []
  const raw = (request as { sessionIds?: unknown }).sessionIds
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []
}
