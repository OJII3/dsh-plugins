import { describe, expect, test } from 'bun:test'
import {
  APPLIED_TABLE_NAME,
  DOMAIN_SPEC,
  SELECTION_VALUE_SCHEMA,
  USED_PROJECTION_DEFINITION,
  USED_STATE_SCHEMA,
  WORKSPACE_TABLE_NAME,
  canApplyOnCreated,
  catalogKey,
  deletedSessionIds,
  hasRecordedSelection,
  isPluginAppliedSelection,
  isReplaceableAppliedState,
  isUnusedState,
  normalizeSelection,
  sameSelection,
  selectionFromSessionEvent,
  selectionMatchesState,
  storageKey,
  workspaceDeleteFromChange,
  workspacePutFromChange,
} from './src/helpers.ts'
interface PluginEntry {
  apply: (ctx: any) => unknown
  inject: string[]
  name: string
}

const { apply, inject, name } = (await import('./lib/index.js')) as unknown as PluginEntry

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0))

interface FakeEvent {
  type: string
  data?: any
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createSession(id: string, events: FakeEvent[] = []) {
  return {
    id,
    events,
    requestHeader() {
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index]
        if (event?.type === 'request/header') return event.data.header
      }
      return undefined
    },
    append(type: string, data: any) {
      events.push({ type, data })
    },
  }
}

function createHarness(options: {
  workspaces?: Record<string, string[]>
  memories?: Record<string, any>
  applied?: Record<string, any>
  catalog?: (provider: string, model: string) => boolean | Promise<boolean>
} = {}) {
  const listeners = new Map<string, Array<(...args: any[]) => any>>()
  const logs: string[] = []
  const workspaceRecords = new Map<string, any>()
  for (const [id, selection] of Object.entries(options.memories ?? {})) {
    workspaceRecords.set(storageKey(id), selection)
  }
  const appliedRecords = new Map<string, any>()
  for (const [id, selection] of Object.entries(options.applied ?? {})) {
    appliedRecords.set(storageKey(id), selection)
  }
  const workspaceSessions = new Map<string, Set<string>>()
  for (const [id, sessionIds] of Object.entries(options.workspaces ?? {})) {
    workspaceSessions.set(id, new Set(sessionIds))
  }
  const agents = new Map<string, any>()
  const puts: Array<{ table: string; key: string; value: any }> = []
  const deletes: Array<{ table: string; key: string }> = []
  const effects: Array<() => any> = []
  const services: Record<string, any> = {}
  const injectCallbacks: Array<{ deps: string[]; callback: (ctx: any) => any }> = []
  let openedSpec: any
  let closed = false

  const assertOpen = () => {
    if (closed) throw new Error('domain is closed')
  }

  const makeTable = (tableName: string, records: Map<string, any>) => ({
    get(key: string) {
      assertOpen()
      return records.get(key)
    },
    entries() {
      assertOpen()
      return records.entries()
    },
    keys() {
      assertOpen()
      return records.keys()
    },
    get size() {
      assertOpen()
      return records.size
    },
    async put(key: string, value: any) {
      assertOpen()
      puts.push({ table: tableName, key, value })
      records.set(key, value)
    },
    async delete(key: string) {
      assertOpen()
      const existed = records.delete(key)
      if (existed) deletes.push({ table: tableName, key })
      return existed
    },
    async deleteMany(keys: string[]) {
      assertOpen()
      let count = 0
      for (const key of keys) {
        if (records.delete(key)) {
          deletes.push({ table: tableName, key })
          count += 1
        }
      }
      return count
    },
  })

  const tables: Record<string, ReturnType<typeof makeTable>> = {
    [WORKSPACE_TABLE_NAME]: makeTable(WORKSPACE_TABLE_NAME, workspaceRecords),
    [APPLIED_TABLE_NAME]: makeTable(APPLIED_TABLE_NAME, appliedRecords),
  }

  const domain = {
    name: 'project_model_memory',
    table: (tableName: string) => {
      const table = tables[tableName]
      if (table === undefined) throw new Error(`unknown table ${tableName}`)
      return table
    },
    async close() {
      closed = true
    },
  }

  const workspaceRegistry = {
    resolveBySession(sessionId: string) {
      for (const [id, sessionIds] of workspaceSessions) {
        if (sessionIds.has(sessionId)) return { id }
      }
      return undefined
    },
    get(id: string) {
      const sessionIds = workspaceSessions.get(id)
      return sessionIds === undefined ? undefined : { id, sessionIds: [...sessionIds] }
    },
    list() {
      return [...workspaceSessions.entries()].map(([id, sessionIds]) => ({ id, sessionIds: [...sessionIds] }))
    },
  }

  const ctx: any = {
    logger: {
      warn: (...args: any[]) => {
        logs.push(args.map(String).join(' '))
      },
      error: (...args: any[]) => {
        logs.push(args.map(String).join(' '))
      },
    },
    storageDomain: {
      async open(spec: any) {
        openedSpec = spec
        return domain
      },
    },
    sessionProjections: {
      async register(definition: any) {
        return {
          stateOf(session: any) {
            let state = definition.init(session.header, 0)
            for (const event of session.events) state = definition.apply(state, event)
            return state
          },
        }
      },
    },
    llm: {
      async isModelInCatalog(provider: string, model: string) {
        if (options.catalog === undefined) return true
        return await options.catalog(provider, model)
      },
    },
    effect(fn: () => any) {
      const disposer = fn()
      effects.push(disposer)
      return disposer
    },
    on(event: string, listener: (...args: any[]) => any) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        listeners.set(event, current.filter(entry => entry !== listener))
      }
    },
    get(service: string) {
      return services[service]
    },
    inject(deps: string[], callback: (ctx: any) => any) {
      if (deps.every(dep => services[dep] !== undefined)) {
        callback(ctx)
      } else {
        injectCallbacks.push({ deps, callback })
      }
    },
  }

  services.workspaceRegistry = workspaceRegistry
  services.agents = {
    get: (id: string) => agents.get(id),
  }

  const emitSync = (event: string, ...args: any[]) => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(...args)
  }

  const createAgent = (session: any) => {
    const agent: any = {
      id: session.id,
      session,
      model: {
        current() {
          for (let index = session.events.length - 1; index >= 0; index -= 1) {
            const event = session.events[index]
            if (event?.type === 'model/selection') return event.data
          }
          return undefined
        },
        select(selection: any) {
          session.append('model/selection', selection)
          emitSync('session/event', session, { type: 'model/selection', data: selection })
        },
      },
    }
    agents.set(session.id, agent)
    return agent
  }

  const recordSessionEvent = (session: any, event: FakeEvent) => {
    session.append(event.type, event.data)
    emitSync('session/event', session, event)
  }

  const activateService = (serviceName: string, value: any) => {
    services[serviceName] = value
    for (let index = injectCallbacks.length - 1; index >= 0; index -= 1) {
      const entry = injectCallbacks[index]
      if (entry === undefined) continue
      if (entry.deps.every(dep => services[dep] !== undefined)) {
        injectCallbacks.splice(index, 1)
        entry.callback(ctx)
      }
    }
  }

  return {
    ctx,
    workspaceRecords,
    appliedRecords,
    workspaceSessions,
    agents,
    puts,
    deletes,
    logs,
    services,
    workspaceRegistry,
    createAgent,
    recordSessionEvent,
    emitSync,
    activateService,
    attachSession(workspaceId: string, sessionId: string) {
      const sessions = workspaceSessions.get(workspaceId)
      if (sessions === undefined) throw new Error(`unknown workspace ${workspaceId}`)
      sessions.add(sessionId)
      return { sessionIds: [...sessions] }
    },
    removeWorkspace(workspaceId: string) {
      workspaceSessions.delete(workspaceId)
    },
    memory(workspaceId: string) {
      return workspaceRecords.get(storageKey(workspaceId))
    },
    applied(sessionId: string) {
      return appliedRecords.get(storageKey(sessionId))
    },
    appliedSelection(sessionId: string) {
      return appliedRecords.get(storageKey(sessionId))?.selection
    },
    get openedSpec() {
      return openedSpec
    },
    get closed() {
      return closed
    },
    async emit(event: string, ...args: any[]) {
      for (const listener of [...(listeners.get(event) ?? [])]) await listener(...args)
    },
    async dispose() {
      for (const disposer of effects.reverse()) {
        if (typeof disposer === 'function') await disposer()
      }
    },
  }
}

describe('pure helpers', () => {
  test('normalizes and compares selections', () => {
    expect(normalizeSelection({ provider: 'p', model: 'm' })).toEqual({ provider: 'p', model: 'm' })
    expect(normalizeSelection({ provider: 'p', model: 'm', reasoningEffort: 'high' }))
      .toEqual({ provider: 'p', model: 'm', reasoningEffort: 'high' })
    expect(normalizeSelection({ provider: '', model: 'm' })).toBeUndefined()
    expect(normalizeSelection({ provider: 'p', model: 'm', reasoningEffort: '' })).toBeUndefined()
    expect(normalizeSelection(null)).toBeUndefined()
    expect(sameSelection({ provider: 'p', model: 'm' }, { provider: 'p', model: 'm' })).toBe(true)
    expect(sameSelection({ provider: 'p', model: 'm' }, { provider: 'p', model: 'm', reasoningEffort: 'high' })).toBe(false)
    expect(sameSelection(undefined, { provider: 'p', model: 'm' })).toBe(false)
    expect(catalogKey({ provider: 'p', model: 'm' })).toBe('p\u0000m')
    expect(storageKey('session/a.b:c')).toMatch(/^[a-zA-Z0-9_-]+$/)
    expect(storageKey('session/a.b:c')).not.toBe(storageKey('session/a.b:d'))
  })

  test('extracts selections from session events', () => {
    expect(selectionFromSessionEvent({ type: 'model/selection', data: { provider: 'p', model: 'm' } }))
      .toEqual({ provider: 'p', model: 'm' })
    expect(selectionFromSessionEvent({
      type: 'request/header',
      data: {
        header: {
          config: { provider: 'p', model: 'm', reasoningEffort: 'high' },
          adapterDefaults: { reasoningEffort: true },
        },
      },
    })).toEqual({ provider: 'p', model: 'm' })
    expect(selectionFromSessionEvent({
      type: 'request/header',
      data: { header: { config: { provider: 'p', model: 'm', reasoningEffort: 'high' } } },
    })).toEqual({ provider: 'p', model: 'm', reasoningEffort: 'high' })
    expect(selectionFromSessionEvent({ type: 'user/message', data: {} })).toBeUndefined()
    expect(selectionFromSessionEvent({ type: 'model/selection', data: { provider: 'p' } })).toBeUndefined()
  })

  test('folds the session memory projection', () => {
    const initial = USED_PROJECTION_DEFINITION.init()
    expect(initial).toEqual({ selection: null, requested: false, started: false })
    expect(isUnusedState(initial)).toBe(true)
    expect(hasRecordedSelection(initial)).toBe(false)
    const ignored = USED_PROJECTION_DEFINITION.apply(initial, { type: 'user/message' })
    expect(ignored).toBe(initial)
    const selected = USED_PROJECTION_DEFINITION.apply(initial, {
      type: 'model/selection',
      data: { provider: 'p', model: 'm' },
    })
    expect(selected).toEqual({ selection: { provider: 'p', model: 'm' }, requested: false, started: false })
    expect(isUnusedState(selected)).toBe(false)
    expect(hasRecordedSelection(selected)).toBe(true)
    expect(selectionMatchesState(selected, { provider: 'p', model: 'm' })).toBe(true)
    expect(selectionMatchesState(selected, { provider: 'p', model: 'other' })).toBe(false)
    const requested = USED_PROJECTION_DEFINITION.apply(initial, { type: 'request/header' })
    expect(requested).toEqual({ selection: null, requested: true, started: false })
    expect(isUnusedState(requested)).toBe(false)
    const started = USED_PROJECTION_DEFINITION.apply(initial, { type: 'turn/start' })
    expect(started).toEqual({ selection: null, requested: false, started: true })
    expect(isUnusedState(started)).toBe(false)
    expect(USED_PROJECTION_DEFINITION.apply(selected, { type: 'turn/start' }))
      .toEqual({ selection: { provider: 'p', model: 'm' }, requested: false, started: true })
    expect(USED_PROJECTION_DEFINITION.apply(selected, {
      type: 'model/selection',
      data: { provider: 'p', model: 'm' },
    })).toBe(selected)
  })

  test('decides replaceability and creation policy', () => {
    const applied = { provider: 'p', model: 'old' }
    const blank = {
      selection: { provider: 'p', model: 'old' },
      requested: false,
      started: false,
    }
    expect(isReplaceableAppliedState(blank, applied)).toBe(true)
    expect(isReplaceableAppliedState(blank, { provider: 'p', model: 'other' })).toBe(false)
    expect(isReplaceableAppliedState(blank, null)).toBe(false)
    expect(isReplaceableAppliedState({ ...blank, started: true }, applied)).toBe(false)
    expect(isReplaceableAppliedState({ ...blank, requested: true }, applied)).toBe(false)
    expect(isPluginAppliedSelection(blank, applied)).toBe(true)
    expect(isPluginAppliedSelection({ ...blank, selection: null }, applied)).toBe(false)
    expect(canApplyOnCreated('startup', true)).toBe(true)
    expect(canApplyOnCreated('resume', true)).toBe(true)
    expect(canApplyOnCreated('resume', false)).toBe(false)
    expect(canApplyOnCreated('clear', true)).toBe(false)
    expect(canApplyOnCreated('compact', true)).toBe(false)
  })

  test('extracts workspace domain changes and deleted sessions', () => {
    expect(workspacePutFromChange({
      domain: 'workspace',
      table: 'workspaces',
      operation: 'put',
      key: 'w1',
      value: { sessionIds: ['s1', 2, 's2'] },
    })).toEqual({ workspaceId: 'w1', sessionIds: ['s1', 's2'] })
    expect(workspacePutFromChange({
      domain: 'project_model_memory',
      table: 'workspaces',
      operation: 'put',
      key: 'w1',
      value: { sessionIds: ['s1'] },
    })).toBeUndefined()
    expect(workspacePutFromChange({
      domain: 'workspace',
      table: 'environments',
      operation: 'put',
      key: 'w1',
      value: {},
    })).toBeUndefined()
    expect(workspaceDeleteFromChange({
      domain: 'workspace',
      table: 'workspaces',
      operation: 'deleted',
      key: 'w1',
    })).toBe('w1')
    expect(workspaceDeleteFromChange({
      domain: 'workspace',
      table: 'workspaces',
      operation: 'put',
      key: 'w1',
    })).toBeUndefined()
    expect(deletedSessionIds({ sessionIds: ['s1', 2, 's2'] })).toEqual(['s1', 's2'])
    expect(deletedSessionIds(null)).toEqual([])
  })

  test('declares a per-record domain with parse and safeParse schemas', () => {
    expect(DOMAIN_SPEC.name).toBe('project_model_memory')
    expect(DOMAIN_SPEC.layout).toBe('per-record')
    expect(DOMAIN_SPEC.invalidRecords).toBe('backup-and-skip')
    expect(Object.keys(DOMAIN_SPEC.tables).sort()).toEqual([APPLIED_TABLE_NAME, WORKSPACE_TABLE_NAME].sort())
    expect(SELECTION_VALUE_SCHEMA.parse({ provider: 'p', model: 'm' })).toEqual({ provider: 'p', model: 'm' })
    expect(SELECTION_VALUE_SCHEMA.safeParse({ provider: 'p', model: 'm' }).success).toBe(true)
    expect(SELECTION_VALUE_SCHEMA.safeParse({ provider: 'p' }).success).toBe(false)
    expect(USED_PROJECTION_DEFINITION.stateVersion).toBe(2)
    expect(USED_STATE_SCHEMA.safeParse({ selection: null, requested: false, started: false }).success).toBe(true)
    expect(USED_STATE_SCHEMA.safeParse({ selection: { provider: 'p' }, requested: false, started: false }).success).toBe(false)
    expect(USED_STATE_SCHEMA.parse({ selection: { provider: 'p', model: 'm' }, requested: true, started: false }))
      .toEqual({ selection: { provider: 'p', model: 'm' }, requested: true, started: false })
  })
})

describe('plugin', () => {
  test('exposes its name and required services', () => {
    expect(name).toBe('project-model-memory')
    expect(inject).toEqual(['storageDomain', 'sessionProjections', 'llm'])
  })

  test('remembers the last explicit selection per workspace without rewriting equal values', async () => {
    const harness = createHarness({ workspaces: { w1: ['s1'], w2: ['s2'] } })
    await apply(harness.ctx)
    expect(harness.openedSpec.layout).toBe('per-record')

    const session = createSession('s1')
    harness.emitSync('session/event', session, { type: 'model/selection', data: { provider: 'p', model: 'm1' } })
    await flush()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'm1' })
    expect(harness.puts.filter(put => put.table === WORKSPACE_TABLE_NAME)).toHaveLength(1)

    harness.emitSync('session/event', session, { type: 'model/selection', data: { provider: 'p', model: 'm1' } })
    await flush()
    expect(harness.puts.filter(put => put.table === WORKSPACE_TABLE_NAME)).toHaveLength(1)

    const ungrouped = createSession('s3')
    harness.emitSync('session/event', ungrouped, { type: 'model/selection', data: { provider: 'p', model: 'm2' } })
    await flush()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'm1' })
    expect(harness.memory('w2')).toBeUndefined()

    const other = createSession('s2', [
      { type: 'model/selection', data: { provider: 'p2', model: 'm3' } },
    ])
    harness.emitSync('session/event', other, {
      type: 'request/header',
      data: {
        header: {
          config: { provider: 'p2', model: 'm3', reasoningEffort: 'high' },
          adapterDefaults: { reasoningEffort: true },
        },
      },
    })
    await flush()
    expect(harness.memory('w2')).toEqual({ provider: 'p2', model: 'm3' })
  })

  test('ignores a default request and a mismatched request header', async () => {
    const harness = createHarness({
      workspaces: { w1: ['s1'], w2: ['s2'], w3: ['s3'] },
      memories: { w1: { provider: 'p', model: 'remembered' } },
    })
    await apply(harness.ctx)

    const request = {
      type: 'request/header',
      data: { header: { config: { provider: 'p', model: 'default' } } },
    }
    const remembered = createSession('s1', [request])
    harness.emitSync('session/event', remembered, request)
    await flush()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'remembered' })

    const empty = createSession('s2', [request])
    harness.emitSync('session/event', empty, request)
    await flush()
    expect(harness.memory('w2')).toBeUndefined()

    const mismatched = createSession('s3', [
      { type: 'model/selection', data: { provider: 'p', model: 'chosen' } },
      { type: 'request/header', data: { header: { config: { provider: 'p', model: 'other' } } } },
    ])
    harness.emitSync('session/event', mismatched, mismatched.events[1]!)
    await flush()
    expect(harness.memory('w3')).toBeUndefined()
  })

  test('reproduces the real create order: agent/created before workspace attach', async () => {
    const harness = createHarness({
      workspaces: { w1: [] },
      memories: { w1: { provider: 'p', model: 'm1' } },
    })
    await apply(harness.ctx)
    await flush()

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    await harness.emit('agent/created', { agent, source: 'startup' })
    expect(session.events).toEqual([])

    const value = harness.attachSession('w1', 's1')
    harness.emitSync('domain/changed', {
      domain: 'workspace',
      table: 'workspaces',
      operation: 'put',
      key: 'w1',
      value,
    })
    expect(session.events).toEqual([{ type: 'model/selection', data: { provider: 'p', model: 'm1' } }])
  })

  test('applies before wake so the first step reads the remembered model', async () => {
    const harness = createHarness({
      workspaces: { w1: ['s1'] },
      memories: { w1: { provider: 'p', model: 'm1' } },
    })
    await apply(harness.ctx)
    await flush()

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
    // Real order: inbox/inserted -> wakeDriver -> turn/start -> preStep model.current().
    harness.recordSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })

    expect(session.events.map(event => event.type)).toEqual(['model/selection', 'turn/start'])
    expect(agent.model.current()).toEqual({ provider: 'p', model: 'm1' })
    await flush()
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'm1' })
  })

  test('does not apply an unresolved catalog before the first step', async () => {
    const gate = deferred<boolean>()
    const harness = createHarness({
      workspaces: { w1: ['s1'] },
      memories: { w1: { provider: 'p', model: 'm1' } },
      catalog: () => gate.promise,
    })
    await apply(harness.ctx)

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
    expect(session.events).toEqual([])
    expect(agent.model.current()).toBeUndefined()

    gate.resolve(true)
    await flush()
    expect(session.events).toEqual([{ type: 'model/selection', data: { provider: 'p', model: 'm1' } }])
    expect(agent.model.current()).toEqual({ provider: 'p', model: 'm1' })
  })

  test('does not apply after a turn has started', async () => {
    const gate = deferred<boolean>()
    const harness = createHarness({
      workspaces: { w1: ['s1'] },
      memories: { w1: { provider: 'p', model: 'm1' } },
      catalog: () => gate.promise,
    })
    await apply(harness.ctx)

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
    harness.recordSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })

    gate.resolve(true)
    await flush()
    expect(session.events).toEqual([{ type: 'turn/start', data: { turn: 1 } }])
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'm1' })
  })

  test('does not overwrite memory when a default request wins a pre-step race', async () => {
    const gate = deferred<boolean>()
    const harness = createHarness({
      workspaces: { w1: ['s1'] },
      memories: { w1: { provider: 'p', model: 'remembered' } },
      catalog: () => gate.promise,
    })
    await apply(harness.ctx)

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
    harness.recordSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
    gate.resolve(true)
    await flush()
    harness.recordSessionEvent(session, {
      type: 'request/header',
      data: { header: { config: { provider: 'p', model: 'default' } } },
    })
    await flush()

    expect(session.events.some(event => event.type === 'model/selection')).toBe(false)
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'remembered' })
  })

  test('updates a live reused blank session with a newer remembered model', async () => {
    const harness = createHarness({
      workspaces: { w1: ['s1', 's2'] },
      memories: { w1: { provider: 'p', model: 'old' } },
    })
    await apply(harness.ctx)
    await flush()

    const blank = createSession('s1')
    const blankAgent = harness.createAgent(blank)
    harness.emitSync('domain/changed', {
      domain: 'workspace',
      table: 'workspaces',
      operation: 'put',
      key: 'w1',
      value: { sessionIds: ['s1', 's2'] },
    })
    expect(blank.events.at(-1)).toEqual({ type: 'model/selection', data: { provider: 'p', model: 'old' } })
    await flush()
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'old' })

    const other = createSession('s2')
    harness.recordSessionEvent(other, { type: 'model/selection', data: { provider: 'p', model: 'new' } })
    await flush()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'new' })
    // The blank live session is updated when the workspace memory changes,
    // before it is reused.
    expect(blank.events.at(-1)).toEqual({ type: 'model/selection', data: { provider: 'p', model: 'new' } })
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'new' })

    harness.emitSync('agent/inbox/inserted', { agent: blankAgent, message: { id: 'm1' } })
    expect(blank.events.at(-1)).toEqual({ type: 'model/selection', data: { provider: 'p', model: 'new' } })
    await flush()
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'new' })
  })

  test('updates a resumed blank session with a newer remembered model', async () => {
    const harness = createHarness({
      workspaces: { w1: ['s1'] },
      memories: { w1: { provider: 'p', model: 'new' } },
      applied: { s1: { workspaceId: 'w1', selection: { provider: 'p', model: 'old' } } },
    })
    await apply(harness.ctx)
    await flush()

    const session = createSession('s1', [
      { type: 'model/selection', data: { provider: 'p', model: 'old' } },
    ])
    const agent = harness.createAgent(session)
    await harness.emit('agent/created', { agent, source: 'resume' })
    expect(session.events.at(-1)).toEqual({ type: 'model/selection', data: { provider: 'p', model: 'new' } })
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'new' })
  })

  test('does not overwrite a user choice on a blank session', async () => {
    const harness = createHarness({
      workspaces: { w1: ['s1', 's2'] },
      memories: { w1: { provider: 'p', model: 'old' } },
    })
    await apply(harness.ctx)
    await flush()

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('domain/changed', {
      domain: 'workspace',
      table: 'workspaces',
      operation: 'put',
      key: 'w1',
      value: { sessionIds: ['s1', 's2'] },
    })
    await flush()
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'old' })

    harness.recordSessionEvent(session, { type: 'model/selection', data: { provider: 'p', model: 'user' } })
    await flush()
    expect(harness.applied('s1')).toBeUndefined()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'user' })

    const other = createSession('s2')
    harness.recordSessionEvent(other, { type: 'model/selection', data: { provider: 'p', model: 'newer' } })
    await flush()
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
    expect(session.events.at(-1)).toEqual({ type: 'model/selection', data: { provider: 'p', model: 'user' } })
  })

  test('a stale plugin-applied selection does not overwrite a newer remembered model on request', async () => {
    const harness = createHarness({
      workspaces: { w1: ['s1', 's2'] },
      memories: { w1: { provider: 'p', model: 'old' } },
    })
    await apply(harness.ctx)
    await flush()

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('domain/changed', {
      domain: 'workspace',
      table: 'workspaces',
      operation: 'put',
      key: 'w1',
      value: { sessionIds: ['s1', 's2'] },
    })
    await flush()
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'old' })

    // Once the session has started a turn it is no longer eligible for memory
    // updates, so it keeps using the plugin-applied old model.
    harness.recordSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })

    const other = createSession('s2')
    harness.recordSessionEvent(other, { type: 'model/selection', data: { provider: 'p', model: 'new' } })
    await flush()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'new' })

    harness.recordSessionEvent(session, {
      type: 'request/header',
      data: { header: { config: { provider: 'p', model: 'old' } } },
    })
    await flush()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'new' })
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'old' })

    // A second header in the same session (for example after a resume or a
    // header change) must not overwrite the newer memory either.
    harness.recordSessionEvent(session, {
      type: 'request/header',
      data: { header: { config: { provider: 'p', model: 'old' } } },
    })
    await flush()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'new' })
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'old' })

    // The session is now used (requested=true), so retaining the marker does
    // not make it replaceable by a later memory change.
    harness.recordSessionEvent(other, { type: 'model/selection', data: { provider: 'p', model: 'newer' } })
    await flush()
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm2' } })
    await flush()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'newer' })
    expect(session.events.filter(event => event.type === 'model/selection')).toHaveLength(1)
    expect(agent.session.events.some((event: FakeEvent) => event.type === 'request/header')).toBe(true)
  })

  test('retries application after a stale negative catalog result is refreshed', async () => {
    const realNow = Date.now
    let now = realNow()
    Date.now = () => now
    try {
      let available = false
      const harness = createHarness({
        workspaces: { w1: ['s1'] },
        memories: { w1: { provider: 'p', model: 'm1' } },
        catalog: () => available,
      })
      await apply(harness.ctx)
      await flush()

      const session = createSession('s1')
      const agent = harness.createAgent(session)
      harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
      await flush()
      expect(session.events).toEqual([])

      available = true
      now += 31_000
      harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm2' } })
      await flush()
      expect(session.events).toEqual([{ type: 'model/selection', data: { provider: 'p', model: 'm1' } }])
    } finally {
      Date.now = realNow
    }
  })

  test('deleting a workspace also clears its applied session records', async () => {
    const harness = createHarness({
      workspaces: { w1: ['s1'] },
      memories: { w1: { provider: 'p', model: 'm1' } },
    })
    await apply(harness.ctx)
    await flush()

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
    await flush()
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'm1' })

    harness.emitSync('domain/changed', {
      domain: 'workspace',
      table: 'workspaces',
      operation: 'deleted',
      key: 'w1',
    })
    await flush()
    expect(harness.memory('w1')).toBeUndefined()
    expect(harness.applied('s1')).toBeUndefined()
  })

  test('startup cleanup removes applied records for missing workspaces', async () => {
    const harness = createHarness({
      workspaces: { w1: [] },
      memories: { w1: { provider: 'p', model: 'm1' } },
      applied: {
        s1: { workspaceId: 'w1', selection: { provider: 'p', model: 'm1' } },
        s2: { workspaceId: 'gone', selection: { provider: 'p', model: 'm2' } },
      },
    })
    await apply(harness.ctx)
    await flush()

    expect(harness.applied('s1')).toEqual({ workspaceId: 'w1', selection: { provider: 'p', model: 'm1' } })
    expect(harness.applied('s2')).toBeUndefined()
  })

  test('does not block agent/created on catalog validation', async () => {
    const gate = deferred<boolean>()
    const harness = createHarness({
      workspaces: { w1: ['s1'] },
      memories: { w1: { provider: 'p', model: 'm1' } },
      catalog: () => gate.promise,
    })
    await apply(harness.ctx)

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    await harness.emit('agent/created', { agent, source: 'resume' })
    expect(session.events).toEqual([])

    gate.resolve(true)
    await flush()
    expect(session.events).toEqual([{ type: 'model/selection', data: { provider: 'p', model: 'm1' } }])
  })

  test('skips a remembered model missing from the provider catalog', async () => {
    const harness = createHarness({
      workspaces: { w1: ['s1'] },
      memories: { w1: { provider: 'p', model: 'gone' } },
      catalog: () => false,
    })
    await apply(harness.ctx)
    await flush()

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
    await harness.emit('agent/created', { agent, source: 'resume' })
    await flush()

    expect(session.events).toEqual([])
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'gone' })
  })

  test('does not cache catalog errors as unavailable and logs once', async () => {
    let shouldThrow = true
    const harness = createHarness({
      workspaces: { w1: ['s1'] },
      memories: { w1: { provider: 'p', model: 'm1' } },
      catalog: () => {
        if (shouldThrow) throw new Error('catalog unavailable')
        return true
      },
    })
    await apply(harness.ctx)
    await flush()

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
    await flush()
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm2' } })
    await flush()
    expect(session.events).toEqual([])
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'm1' })
    expect(harness.logs.filter(line => line.includes('model catalog check failed'))).toHaveLength(1)

    shouldThrow = false
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm3' } })
    await flush()
    expect(session.events).toEqual([{ type: 'model/selection', data: { provider: 'p', model: 'm1' } }])
  })

  test('does not recreate a deleted workspace memory from a queued save', async () => {
    const harness = createHarness({ workspaces: { w1: ['s1'] } })
    await apply(harness.ctx)

    const session = createSession('s1')
    harness.emitSync('session/event', session, { type: 'model/selection', data: { provider: 'p', model: 'm1' } })
    harness.removeWorkspace('w1')
    await flush()
    expect(harness.memory('w1')).toBeUndefined()
  })

  test('forgets a deleted workspace and cleans stale records', async () => {
    const harness = createHarness({
      workspaces: { w1: [] },
      memories: {
        w1: { provider: 'p', model: 'm1' },
        stale: { provider: 'p', model: 'm2' },
      },
    })
    await apply(harness.ctx)
    await flush()
    expect(harness.memory('stale')).toBeUndefined()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'm1' })

    harness.emitSync('domain/changed', {
      domain: 'workspace',
      table: 'workspaces',
      operation: 'deleted',
      key: 'w1',
    })
    await flush()
    expect(harness.memory('w1')).toBeUndefined()
  })

  test('cleans stale records when the workspace registry becomes active later', async () => {
    const harness = createHarness({
      workspaces: { w1: [] },
      memories: {
        w1: { provider: 'p', model: 'm1' },
        stale: { provider: 'p', model: 'm2' },
      },
    })
    delete harness.services.workspaceRegistry
    await apply(harness.ctx)
    await flush()
    expect(harness.memory('stale')).toEqual({ provider: 'p', model: 'm2' })

    harness.activateService('workspaceRegistry', harness.workspaceRegistry)
    await flush()
    expect(harness.memory('stale')).toBeUndefined()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'm1' })
  })

  test('stays inactive when no workspace registry is mounted', async () => {
    const harness = createHarness({
      memories: { w1: { provider: 'p', model: 'm1' } },
    })
    delete harness.services.workspaceRegistry
    await apply(harness.ctx)

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('session/event', session, { type: 'model/selection', data: { provider: 'p', model: 'm2' } })
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
    await harness.emit('agent/created', { agent, source: 'startup' })
    await flush()

    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'm1' })
    expect(session.events).toEqual([])
  })

  test('clears the applied record when a session is permanently deleted', async () => {
    const harness = createHarness({
      workspaces: { w1: ['s1'] },
      memories: { w1: { provider: 'p', model: 'm1' } },
    })
    await apply(harness.ctx)
    await flush()

    const session = createSession('s1')
    const agent = harness.createAgent(session)
    harness.emitSync('agent/inbox/inserted', { agent, message: { id: 'm1' } })
    await flush()
    expect(harness.appliedSelection('s1')).toEqual({ provider: 'p', model: 'm1' })

    harness.emitSync('workspace/session-deleted', { sessionIds: ['s1'] })
    await flush()
    expect(harness.applied('s1')).toBeUndefined()
  })

  test('drains a pending write on dispose and stops new writes', async () => {
    const harness = createHarness({ workspaces: { w1: ['s1'] } })
    await apply(harness.ctx)

    const session = createSession('s1')
    harness.emitSync('session/event', session, { type: 'model/selection', data: { provider: 'p', model: 'm1' } })
    await harness.dispose()
    expect(harness.closed).toBe(true)
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'm1' })

    const other = createSession('s2')
    harness.emitSync('session/event', other, { type: 'model/selection', data: { provider: 'p', model: 'm2' } })
    await flush()
    expect(harness.memory('w1')).toEqual({ provider: 'p', model: 'm1' })
  })
})
