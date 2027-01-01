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

export const DOMAIN_NAME = 'project_model_memory'
export const WORKSPACE_TABLE_NAME = 'workspaces'
export const APPLIED_TABLE_NAME = 'applied_sessions'
export const WORKSPACE_DOMAIN = 'workspace'
export const WORKSPACE_TABLE = 'workspaces'
export const USED_PROJECTION_KEY = 'projectModelMemoryUsed'

export function storageKey(id: string): string {
  return Buffer.from(String(id), 'utf8').toString('base64url')
}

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

export function sameSelection(
  left: ModelSelection | null | undefined,
  right: ModelSelection | null | undefined,
): boolean {
  if (left === null || left === undefined || right === null || right === undefined) return false
  return left.provider === right.provider
    && left.model === right.model
    && left.reasoningEffort === right.reasoningEffort
}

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

export function selectionFromSessionEvent(event: unknown): ModelSelection | undefined {
  if (event === null || typeof event !== 'object') return undefined
  const record = event as { type?: unknown; data?: unknown }
  if (record.type === 'model/selection') return normalizeSelection(record.data)
  if (record.type === 'request/header') return selectionFromRequestHeader(record.data)
  return undefined
}

export function catalogKey(selection: ModelSelection): string {
  return `${selection.provider}\u0000${selection.model}`
}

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

function schemaError(message: string): Error & { issues: Array<{ message: string; path: unknown[] }> } {
  const error = new Error(message) as Error & { issues: Array<{ message: string; path: unknown[] }> }
  error.name = 'SchemaError'
  error.issues = [{ message, path: [] }]
  return error
}

export const SELECTION_VALUE_SCHEMA: ValidationSchema<ModelSelection> = makeSchema((value) => {
  const selection = normalizeSelection(value)
  if (selection === undefined) throw schemaError('invalid model selection record')
  return selection
})

export function normalizeAppliedRecord(value: unknown): AppliedRecord | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as { workspaceId?: unknown; selection?: unknown }
  if (typeof record.workspaceId !== 'string' || record.workspaceId.length === 0) return undefined
  const selection = normalizeSelection(record.selection)
  if (selection === undefined) return undefined
  return { workspaceId: record.workspaceId, selection }
}

export const APPLIED_RECORD_SCHEMA: ValidationSchema<AppliedRecord> = makeSchema((value) => {
  const record = normalizeAppliedRecord(value)
  if (record === undefined) throw schemaError('invalid applied model record')
  return record
})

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

export const USED_PROJECTION_DEFINITION = {
  key: USED_PROJECTION_KEY,
  stateVersion: 2,
  stateSchema: USED_STATE_SCHEMA,
  init(): SessionMemoryState {
    return { selection: null, requested: false, started: false }
  },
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

export function isUnusedState(state: unknown): boolean {
  if (state === null || typeof state !== 'object') return false
  const record = state as { selection?: unknown; requested?: unknown; started?: unknown }
  return record.selection === null
    && record.requested === false
    && record.started === false
}

export function hasRecordedSelection(state: unknown): boolean {
  if (state === null || typeof state !== 'object') return false
  const record = state as { selection?: unknown }
  return record.selection !== null && record.selection !== undefined
}

export function selectionMatchesState(
  state: unknown,
  selection: ModelSelection | null | undefined,
): boolean {
  if (state === null || typeof state !== 'object') return false
  const recorded = (state as { selection?: ModelSelection | null }).selection
  return recorded !== null && recorded !== undefined && sameSelection(recorded, selection)
}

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

export function canApplyOnCreated(source: unknown, eligible: boolean): boolean {
  if (!eligible) return false
  return source === 'startup' || source === 'resume'
}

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

export function workspaceDeleteFromChange(change: unknown): string | undefined {
  if (change === null || typeof change !== 'object') return undefined
  const record = change as { domain?: unknown; table?: unknown; operation?: unknown; key?: unknown }
  if (record.domain !== WORKSPACE_DOMAIN || record.table !== WORKSPACE_TABLE || record.operation !== 'deleted') return undefined
  if (typeof record.key !== 'string' || record.key.length === 0) return undefined
  return record.key
}

export function deletedSessionIds(request: unknown): string[] {
  if (request === null || typeof request !== 'object') return []
  const raw = (request as { sessionIds?: unknown }).sessionIds
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []
}
