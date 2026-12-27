/**
 * Pure helpers for the project-model-memory plugin. Kept free of DSH package
 * imports so the bundle stays dependency-free; the plugin consumes the DSH
 * services through `ctx`.
 */
import { Buffer } from 'node:buffer'

/**
 * @typedef {{ provider: string, model: string, reasoningEffort?: string }} ModelSelection
 * @typedef {{ selection: ModelSelection | null, requested: boolean, started: boolean }} SessionMemoryState
 * @typedef {{ workspaceId: string, selection: ModelSelection }} AppliedRecord
 */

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
 * @param {string} id - Workspace or Session id.
 * @returns {string} A path-safe key.
 */
export function storageKey(id) {
  return Buffer.from(String(id), 'utf8').toString('base64url')
}

/**
 * Normalize one untrusted model selection from an event, a request header, or
 * stored data. Absent or malformed fields are rejected so a bad value never
 * reaches the Agent model selection.
 * @param {unknown} value - Candidate selection.
 * @returns {ModelSelection | undefined} A detached selection, or undefined.
 */
export function normalizeSelection(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = /** @type {Record<string, unknown>} */ (value)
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
 * @param {ModelSelection | null | undefined} left - First selection.
 * @param {ModelSelection | null | undefined} right - Second selection.
 * @returns {boolean} Whether both name the same provider, model, and effort.
 */
export function sameSelection(left, right) {
  if (left === null || left === undefined || right === null || right === undefined) return false
  return left.provider === right.provider
    && left.model === right.model
    && left.reasoningEffort === right.reasoningEffort
}

/**
 * Extract a model selection from a `request/header` event, omitting a
 * reasoning effort the adapter defaulted (mirroring the Agent's own selection
 * projection, so a defaulted effort is never pinned as a choice).
 * @param {unknown} data - The `request/header` event data.
 * @returns {ModelSelection | undefined} The selection, or undefined.
 */
function selectionFromRequestHeader(data) {
  if (data === null || typeof data !== 'object') return undefined
  const header = /** @type {{ header?: unknown }} */ (data).header
  if (header === null || typeof header !== 'object') return undefined
  const headerRecord = /** @type {{ config?: unknown, adapterDefaults?: unknown }} */ (header)
  const config = headerRecord.config
  if (config === null || typeof config !== 'object') return undefined
  const configRecord = /** @type {{ provider?: unknown, model?: unknown, reasoningEffort?: unknown }} */ (config)
  const defaults = headerRecord.adapterDefaults
  const defaultedEffort = defaults !== null && typeof defaults === 'object'
    && /** @type {{ reasoningEffort?: unknown }} */ (defaults).reasoningEffort === true
  return normalizeSelection({
    provider: configRecord.provider,
    model: configRecord.model,
    reasoningEffort: defaultedEffort ? undefined : configRecord.reasoningEffort,
  })
}

/**
 * Extract the selection a session event records. Other event types are
 * ignored cheaply so the session-wide listener stays cheap.
 * @param {unknown} event - One committed session event.
 * @returns {ModelSelection | undefined} The selection, or undefined.
 */
export function selectionFromSessionEvent(event) {
  if (event === null || typeof event !== 'object') return undefined
  const record = /** @type {{ type?: unknown, data?: unknown }} */ (event)
  if (record.type === 'model/selection') return normalizeSelection(record.data)
  if (record.type === 'request/header') return selectionFromRequestHeader(record.data)
  return undefined
}

/**
 * Key one catalog membership check by provider and model.
 * @param {ModelSelection} selection - Selection to key.
 * @returns {string} Stable cache key.
 */
export function catalogKey(selection) {
  return `${selection.provider}\u0000${selection.model}`
}

/**
 * Build a schema object compatible with the runtime's Zod usage (`parse`) and
 * Zod's `safeParse` shape.
 * @template T
 * @param {(value: unknown) => T} validate - Validator returning the normalized value or throwing.
 * @returns {{ parse(value: unknown): T, safeParse(value: unknown): { success: true, data: T } | { success: false, error: Error } }} Schema.
 */
function makeSchema(validate) {
  const schema = {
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
 * @param {string} message - Failure message.
 * @returns {Error & { issues: Array<{ message: string, path: unknown[] }> }} Error.
 */
function schemaError(message) {
  const error = /** @type {Error & { issues: Array<{ message: string, path: unknown[] }> }} */ (new Error(message))
  error.name = 'SchemaError'
  error.issues = [{ message, path: [] }]
  return error
}

/**
 * Validate one stored selection record at the storage-domain boundary.
 * @type {{ parse(value: unknown): ModelSelection, safeParse(value: unknown): { success: true, data: ModelSelection } | { success: false, error: Error } }}
 */
export const SELECTION_VALUE_SCHEMA = makeSchema((value) => {
  const selection = normalizeSelection(value)
  if (selection === undefined) throw schemaError('invalid model selection record')
  return selection
})

/**
 * Normalize one stored plugin-applied record.
 * @param {unknown} value - Candidate record.
 * @returns {AppliedRecord | undefined} Normalized record, or undefined.
 */
export function normalizeAppliedRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = /** @type {{ workspaceId?: unknown, selection?: unknown }} */ (value)
  if (typeof record.workspaceId !== 'string' || record.workspaceId.length === 0) return undefined
  const selection = normalizeSelection(record.selection)
  if (selection === undefined) return undefined
  return { workspaceId: record.workspaceId, selection }
}

/**
 * Validate one stored plugin-applied record at the storage-domain boundary.
 * @type {{ parse(value: unknown): AppliedRecord, safeParse(value: unknown): { success: true, data: AppliedRecord } | { success: false, error: Error } }}
 */
export const APPLIED_RECORD_SCHEMA = makeSchema((value) => {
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
 * @type {{ parse(value: unknown): SessionMemoryState, safeParse(value: unknown): { success: true, data: SessionMemoryState } | { success: false, error: Error } }}
 */
export const USED_STATE_SCHEMA = makeSchema((value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw schemaError('invalid project-model-memory state')
  }
  const record = /** @type {{ selection?: unknown, requested?: unknown, started?: unknown }} */ (value)
  if (typeof record.requested !== 'boolean' || typeof record.started !== 'boolean') {
    throw schemaError('invalid project-model-memory state')
  }
  let selection = null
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
  /** @returns {SessionMemoryState} */
  init() {
    return { selection: null, requested: false, started: false }
  },
  /**
   * @param {SessionMemoryState} state - Previous state.
   * @param {unknown} event - Next committed session event.
   * @returns {SessionMemoryState} Same reference when the event is ignored.
   */
  apply(state, event) {
    if (event === null || typeof event !== 'object') return state
    const record = /** @type {{ type?: unknown, data?: unknown }} */ (event)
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
 * @param {unknown} state - Projection state.
 * @returns {boolean} True only before any choice, request, or turn.
 */
export function isUnusedState(state) {
  return state !== null
    && typeof state === 'object'
    && /** @type {{ selection?: unknown, requested?: unknown, started?: unknown }} */ (state).selection === null
    && /** @type {{ selection?: unknown, requested?: unknown, started?: unknown }} */ (state).requested === false
    && /** @type {{ selection?: unknown, requested?: unknown, started?: unknown }} */ (state).started === false
}

/**
 * Whether a session recorded an explicit model choice.
 * @param {unknown} state - Projection state.
 * @returns {boolean} True when a `model/selection` event exists in the log.
 */
export function hasRecordedSelection(state) {
  return state !== null
    && typeof state === 'object'
    && /** @type {{ selection?: unknown }} */ (state).selection !== null
    && /** @type {{ selection?: unknown }} */ (state).selection !== undefined
}

/**
 * Whether the latest recorded choice equals one selection.
 * @param {unknown} state - Projection state.
 * @param {ModelSelection | null | undefined} selection - Selection to compare.
 * @returns {boolean} Whether they match.
 */
export function selectionMatchesState(state, selection) {
  if (state === null || typeof state !== 'object') return false
  const recorded = /** @type {{ selection?: ModelSelection | null }} */ (state).selection
  return recorded !== null && recorded !== undefined && sameSelection(recorded, selection)
}

/**
 * Whether a session is a blank session whose only choice is the selection this
 * plugin applied. Such a session may be updated to the workspace's newer
 * remembered model when it is reused or resumed.
 * @param {unknown} state - Projection state.
 * @param {ModelSelection | null | undefined} appliedSelection - Selection this plugin recorded for the session.
 * @returns {boolean} Whether replacing the choice is safe.
 */
export function isReplaceableAppliedState(state, appliedSelection) {
  if (state === null || typeof state !== 'object') return false
  const record = /** @type {{ selection?: ModelSelection | null, requested?: unknown, started?: unknown }} */ (state)
  if (record.started !== false || record.requested !== false) return false
  if (record.selection === null || record.selection === undefined) return false
  if (appliedSelection === null || appliedSelection === undefined) return false
  return sameSelection(record.selection, appliedSelection)
}

/**
 * Whether the session's latest choice is one this plugin applied.
 * @param {unknown} state - Projection state.
 * @param {ModelSelection | null | undefined} appliedSelection - Selection this plugin recorded for the session.
 * @returns {boolean} Whether the latest choice is plugin-applied.
 */
export function isPluginAppliedSelection(state, appliedSelection) {
  if (state === null || typeof state !== 'object') return false
  const recorded = /** @type {{ selection?: ModelSelection | null }} */ (state).selection
  if (recorded === null || recorded === undefined) return false
  if (appliedSelection === null || appliedSelection === undefined) return false
  return sameSelection(recorded, appliedSelection)
}

/**
 * Policy for `agent/created`: fresh sessions and history-less resumes may
 * inherit the workspace model; used sessions and clear/compact lifecycles may
 * not be overwritten.
 * @param {unknown} source - Session start source.
 * @param {boolean} eligible - Whether the session is unused or has only a replaceable plugin-applied choice.
 * @returns {boolean} Whether the workspace model may be applied.
 */
export function canApplyOnCreated(source, eligible) {
  if (!eligible) return false
  return source === 'startup' || source === 'resume'
}

/**
 * Extract a newly written workspace record from a `domain/changed` payload.
 * @param {unknown} change - Domain change event payload.
 * @returns {{ workspaceId: string, sessionIds: string[] } | undefined} Workspace id and accounted sessions.
 */
export function workspacePutFromChange(change) {
  if (change === null || typeof change !== 'object') return undefined
  const record = /** @type {{ domain?: unknown, table?: unknown, operation?: unknown, key?: unknown, value?: unknown }} */ (change)
  if (record.domain !== WORKSPACE_DOMAIN || record.table !== WORKSPACE_TABLE || record.operation !== 'put') return undefined
  if (typeof record.key !== 'string' || record.key.length === 0) return undefined
  const value = record.value
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const rawIds = /** @type {{ sessionIds?: unknown }} */ (value).sessionIds
  const sessionIds = Array.isArray(rawIds) ? rawIds.filter(id => typeof id === 'string') : []
  return { workspaceId: record.key, sessionIds }
}

/**
 * Extract the deleted workspace id from a `domain/changed` payload.
 * @param {unknown} change - Domain change event payload.
 * @returns {string | undefined} Deleted workspace id, or undefined.
 */
export function workspaceDeleteFromChange(change) {
  if (change === null || typeof change !== 'object') return undefined
  const record = /** @type {{ domain?: unknown, table?: unknown, operation?: unknown, key?: unknown }} */ (change)
  if (record.domain !== WORKSPACE_DOMAIN || record.table !== WORKSPACE_TABLE || record.operation !== 'deleted') return undefined
  if (typeof record.key !== 'string' || record.key.length === 0) return undefined
  return record.key
}

/**
 * Extract deleted session ids from a `workspace/session-deleted` payload.
 * @param {unknown} request - Deletion announcement.
 * @returns {string[]} Session ids.
 */
export function deletedSessionIds(request) {
  if (request === null || typeof request !== 'object') return []
  const raw = /** @type {{ sessionIds?: unknown }} */ (request).sessionIds
  return Array.isArray(raw) ? raw.filter(id => typeof id === 'string') : []
}
