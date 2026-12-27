/**
 * Project model memory: remembers the last model explicitly chosen in each
 * Workspace and selects it automatically when a new or blank Session starts in
 * that Workspace.
 */
import {
  APPLIED_TABLE_NAME,
  DOMAIN_SPEC,
  USED_PROJECTION_DEFINITION,
  WORKSPACE_TABLE_NAME,
  canApplyOnCreated,
  catalogKey,
  deletedSessionIds,
  hasRecordedSelection,
  isPluginAppliedSelection,
  isReplaceableAppliedState,
  isUnusedState,
  normalizeAppliedRecord,
  normalizeSelection,
  sameSelection,
  selectionFromSessionEvent,
  selectionMatchesState,
  storageKey,
  workspaceDeleteFromChange,
  workspacePutFromChange,
} from './helpers.js'

export const name = 'project-model-memory'
export const inject = ['storageDomain', 'sessionProjections', 'llm']

/** How long a provider catalog result is refreshed in the background. */
const CATALOG_TTL_MS = 30_000

/**
 * Mount the plugin.
 * @param {any} ctx - Plugin context.
 */
export async function apply(ctx) {
  const domain = await ctx.storageDomain.open(DOMAIN_SPEC)
  try {
    await mount(ctx, domain)
  } catch (error) {
    await domain.close().catch(() => {})
    throw error
  }
}

/**
 * Register the projection, listeners, and storage lifecycle on an opened domain.
 * @param {any} ctx - Plugin context.
 * @param {any} domain - Opened project-model-memory storage domain.
 */
async function mount(ctx, domain) {
  const workspaceTable = domain.table(WORKSPACE_TABLE_NAME)
  const appliedTable = domain.table(APPLIED_TABLE_NAME)
  const projection = await ctx.sessionProjections.register(USED_PROJECTION_DEFINITION)

  let active = true
  let writeTail = Promise.resolve()
  const applyingSessions = new WeakSet()
  /** @type {Map<string, import('./helpers.js').AppliedRecord>} */
  const appliedByKey = new Map()
  const warnedSessions = new WeakSet()

  /** @param {string} message */
  const logWarn = (message) => {
    ctx.logger.warn(`project-model-memory: ${message}`)
  }

  /**
   * @param {string} label - What failed.
   * @param {Promise<unknown>} promise - Promise that must not reject unhandled.
   */
  const ignoreRejection = (label, promise) => {
    promise.catch(error => logWarn(`${label} failed: ${String(error)}`))
  }

  try {
    for (const [key, stored] of appliedTable.entries()) {
      const record = normalizeAppliedRecord(stored)
      if (record !== undefined) appliedByKey.set(key, record)
    }
  } catch (error) {
    logWarn(`failed to load applied model state: ${String(error)}`)
  }

  ctx.effect(() => async () => {
    active = false
    await writeTail
    try {
      await domain.close()
    } catch (error) {
      logWarn(`failed to close storage domain: ${String(error)}`)
    }
  }, 'project-model-memory.storage')

  /**
   * Serialize every storage mutation so a compare-then-write cannot interleave
   * with another observation or cleanup. Tasks accepted before disposal still
   * run; new tasks are refused by the callers.
   * @param {() => Promise<void>} task - Storage work.
   */
  const enqueue = (task) => {
    const run = async () => {
      try {
        await task()
      } catch (error) {
        logWarn(`storage task failed: ${String(error)}`)
      }
    }
    writeTail = writeTail.then(run, run)
  }

  /** @type {Map<string, { valid: boolean, checkedAt: number }>} */
  const catalogEntries = new Map()
  /** @type {Map<string, Promise<boolean | undefined>>} */
  const catalogChecks = new Map()
  /** @type {Set<string>} */
  const catalogErrorLogged = new Set()

  /**
   * Read the last confirmed catalog result, even when its refresh interval has
   * elapsed. A stale result keeps synchronous application working while
   * `warmCatalog` refreshes it in the background.
   * @param {import('./helpers.js').ModelSelection} selection - Selection to check.
   * @returns {boolean | undefined} Last confirmed validity, or undefined.
   */
  const readCatalog = (selection) => {
    const entry = catalogEntries.get(catalogKey(selection))
    return entry === undefined ? undefined : entry.valid
  }

  /**
   * @param {import('./helpers.js').ModelSelection} selection - Selection to check.
   * @returns {boolean} Whether the cached result is still fresh.
   */
  const isCatalogFresh = (selection) => {
    const entry = catalogEntries.get(catalogKey(selection))
    return entry !== undefined && Date.now() - entry.checkedAt < CATALOG_TTL_MS
  }

  /**
   * Ask the LLM service whether a selection is currently in its provider's
   * catalog. Concurrent checks of the same route share one request. A failure
   * is not cached as "not in catalog"; it is logged once per route until a
   * later check succeeds.
   * @param {import('./helpers.js').ModelSelection} selection - Selection to check.
   * @returns {Promise<boolean | undefined>} Validity, or undefined on error.
   */
  const checkCatalog = (selection) => {
    const key = catalogKey(selection)
    const pending = catalogChecks.get(key)
    if (pending !== undefined) return pending
    const check = (async () => {
      try {
        const valid = await ctx.llm.isModelInCatalog(selection.provider, selection.model)
        catalogEntries.set(key, { valid, checkedAt: Date.now() })
        catalogErrorLogged.delete(key)
        return valid
      } catch (error) {
        if (!catalogErrorLogged.has(key)) {
          catalogErrorLogged.add(key)
          logWarn(`model catalog check failed for ${selection.provider}/${selection.model}: ${String(error)}`)
        }
        return undefined
      } finally {
        catalogChecks.delete(key)
      }
    })()
    catalogChecks.set(key, check)
    return check
  }

  /**
   * Start a background catalog refresh when the cached result is missing or stale.
   * @param {import('./helpers.js').ModelSelection} selection - Selection to check.
   */
  const warmCatalog = (selection) => {
    if (!isCatalogFresh(selection)) {
      ignoreRejection('catalog check', checkCatalog(selection))
    }
  }

  /**
   * Read the remembered selection for one workspace.
   * @param {string} workspaceId - Workspace id.
   * @returns {import('./helpers.js').ModelSelection | undefined} Remembered selection.
   */
  const readMemory = (workspaceId) => {
    try {
      return workspaceTable.get(storageKey(String(workspaceId)))
    } catch (error) {
      if (active) logWarn(`failed to read remembered model: ${String(error)}`)
      return undefined
    }
  }

  /**
   * Read the record of the selection this plugin applied to a session.
   * @param {string} sessionId - Session id.
   * @returns {import('./helpers.js').AppliedRecord | null} Applied record, or null.
   */
  const readApplied = (sessionId) => appliedByKey.get(storageKey(String(sessionId))) ?? null

  /**
   * Record that this plugin applied a selection to a session. The marker is
   * kept across request headers so an older plugin-applied model can never
   * overwrite a newer remembered model; it is cleared by an explicit user
   * selection, session deletion, or workspace cleanup.
   * @param {any} session - Session that received the selection.
   * @param {string} workspaceId - Workspace that supplied the selection.
   * @param {import('./helpers.js').ModelSelection} selection - Applied selection.
   */
  const rememberApplied = (session, workspaceId, selection) => {
    const key = storageKey(String(session.id))
    const next = { workspaceId: String(workspaceId), selection }
    const current = appliedByKey.get(key)
    appliedByKey.set(key, next)
    if (current !== undefined && current.workspaceId === next.workspaceId
      && sameSelection(current.selection, selection)) return
    enqueue(async () => {
      const latest = appliedByKey.get(key)
      if (latest === undefined || latest.workspaceId !== next.workspaceId
        || !sameSelection(latest.selection, selection)) return
      await appliedTable.put(key, next)
    })
  }

  /**
   * Clear a session's plugin-applied marker.
   * @param {string} sessionId - Session id.
   */
  const forgetApplied = (sessionId) => {
    const key = storageKey(String(sessionId))
    if (!appliedByKey.has(key)) return
    appliedByKey.delete(key)
    enqueue(async () => {
      if (appliedByKey.has(key)) return
      await appliedTable.delete(key)
    })
  }

  /**
   * Report a session inspection failure once per session object.
   * @param {any} session - Session being inspected.
   * @param {unknown} error - Failure.
   */
  const warnSession = (session, error) => {
    if (session !== null && typeof session === 'object') {
      if (warnedSessions.has(session)) return
      warnedSessions.add(session)
    }
    logWarn(`failed to inspect session '${String(session?.id)}': ${String(error)}`)
  }

  /**
   * Read the plugin's projection state for one Session.
   * @param {any} session - Session to inspect.
   * @returns {import('./helpers.js').SessionMemoryState | undefined} Projection state.
   */
  const readSessionState = (session) => {
    try {
      return projection.stateOf(session)
    } catch (error) {
      warnSession(session, error)
      return undefined
    }
  }

  /**
   * Whether a session is unused or holds only a replaceable plugin-applied
   * choice on a blank session.
   * @param {any} session - Session to inspect.
   * @returns {boolean} Whether the workspace model may be applied.
   */
  const isEligibleForMemory = (session) => {
    const state = readSessionState(session)
    if (state === undefined) return false
    if (isUnusedState(state)) return true
    return isReplaceableAppliedState(state, readApplied(session.id)?.selection ?? null)
  }

  /**
   * Check that an Agent is still the live registry entry for its id.
   * @param {any} agent - Candidate Agent.
   * @returns {boolean} Whether the Agent may still be written to.
   */
  const isLiveAgent = (agent) => {
    const agents = ctx.get('agents')
    if (agents === undefined) return true
    return agents.get(agent.id) === agent
  }

  /**
   * Select a remembered model on an eligible live Agent. The caller has already
   * validated the selection against the provider catalog.
   * @param {any} agent - Target Agent.
   * @param {string} workspaceId - Workspace that supplied the selection.
   * @param {import('./helpers.js').ModelSelection} selection - Model to select.
   * @returns {boolean} Whether the selection was applied.
   */
  const applySelection = (agent, workspaceId, selection) => {
    if (!active || !isLiveAgent(agent)) return false
    if (!isEligibleForMemory(agent.session)) return false
    try {
      applyingSessions.add(agent.session)
      agent.model.select(selection)
    } catch (error) {
      logWarn(`failed to apply remembered model to session '${String(agent.id)}': ${String(error)}`)
      return false
    } finally {
      applyingSessions.delete(agent.session)
    }
    rememberApplied(agent.session, workspaceId, selection)
    return true
  }

  /**
   * Validate a remembered model asynchronously and then apply it only if the
   * Agent is still live, the session is still eligible, and the workspace
   * memory still names the same selection.
   * @param {any} agent - Target Agent.
   * @param {string} workspaceId - Workspace that supplied the selection.
   * @param {import('./helpers.js').ModelSelection} selection - Remembered selection.
   * @returns {Promise<boolean>} Whether the selection was applied.
   */
  const validateThenApply = async (agent, workspaceId, selection) => {
    const valid = await checkCatalog(selection)
    if (valid !== true || !active) return false
    if (!isLiveAgent(agent) || !isEligibleForMemory(agent.session)) return false
    const current = readMemory(workspaceId)
    if (current === undefined || !sameSelection(current, selection)) return false
    return applySelection(agent, workspaceId, selection)
  }

  /**
   * Apply synchronously from the last confirmed catalog result; when no result
   * exists yet, start a background validation that cannot touch a started turn.
   * @param {any} agent - Target Agent.
   * @param {string} workspaceId - Workspace that supplies the memory.
   * @returns {boolean} Whether the selection was applied immediately.
   */
  const scheduleApply = (agent, workspaceId) => {
    if (!active || !isLiveAgent(agent) || !isEligibleForMemory(agent.session)) return false
    const selection = readMemory(workspaceId)
    if (selection === undefined) return false
    warmCatalog(selection)
    const cached = readCatalog(selection)
    if (cached === true) return applySelection(agent, workspaceId, selection)
    if (cached === false) {
      // A stale negative result is revalidated in the background; if the model
      // has returned to the catalog, retry the application.
      if (!isCatalogFresh(selection)) {
        ignoreRejection('apply remembered model', validateThenApply(agent, workspaceId, selection))
      }
      return false
    }
    ignoreRejection('apply remembered model', validateThenApply(agent, workspaceId, selection))
    return false
  }

  /**
   * Apply a workspace's remembered model to every eligible live session in it.
   * This updates blank sessions that were reused without an agent/created or
   * workspace-write event.
   * @param {string} workspaceId - Workspace id.
   */
  const applyMemoryToWorkspace = (workspaceId) => {
    if (!active) return
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined || typeof registry.get !== 'function') return
    const workspace = registry.get(workspaceId)
    if (workspace === undefined) return
    const agents = ctx.get('agents')
    if (agents === undefined) return
    for (const sessionId of workspace.sessionIds ?? []) {
      const agent = agents.get(sessionId)
      if (agent !== undefined) scheduleApply(agent, workspaceId)
    }
  }

  /**
   * Remember one selection for a workspace, skipping an unchanged write.
   * @param {string} workspaceId - Workspace id.
   * @param {import('./helpers.js').ModelSelection} selection - Last used selection.
   */
  const saveSelection = (workspaceId, selection) => {
    if (!active) return
    const key = storageKey(String(workspaceId))
    // Do not skip before enqueueing: the table read would see the value before
    // earlier queued writes. The in-chain recheck below is authoritative.
    enqueue(async () => {
      const registry = ctx.get('workspaceRegistry')
      if (registry !== undefined && typeof registry.get === 'function'
        && registry.get(workspaceId) === undefined) return
      const existing = readMemory(workspaceId)
      if (sameSelection(existing, selection)) return
      await workspaceTable.put(key, selection)
      warmCatalog(selection)
      applyMemoryToWorkspace(workspaceId)
    })
  }

  /**
   * Forget a deleted workspace's remembered selection.
   * @param {string} workspaceId - Deleted workspace id.
   */
  const deleteMemory = (workspaceId) => {
    if (!active) return
    const key = storageKey(String(workspaceId))
    const appliedKeys = []
    for (const [appliedKey, record] of appliedByKey) {
      if (record.workspaceId === String(workspaceId)) {
        appliedByKey.delete(appliedKey)
        appliedKeys.push(appliedKey)
      }
    }
    enqueue(async () => {
      await workspaceTable.delete(key)
      if (appliedKeys.length > 0) await appliedTable.deleteMany(appliedKeys)
    })
  }

  let cleanupScheduled = false
  let cleanupDone = false
  let cleanupForcePending = false

  /**
   * Remove remembered models whose workspace no longer exists. Runs again when
   * the Workspace registry becomes available or reloads.
   * @param {boolean} force - Run even when an earlier cleanup already finished.
   * @param {any} registry - Active Workspace registry.
   */
  const scheduleCleanup = (force = false, registry = ctx.get('workspaceRegistry')) => {
    if (!active) return
    if (cleanupScheduled) {
      if (force) cleanupForcePending = true
      return
    }
    if (cleanupDone && !force) return
    if (registry === undefined) return
    cleanupScheduled = true
    cleanupDone = false
    cleanupForcePending = false
    enqueue(async () => {
      try {
        if (!active) return
        const liveIds = new Set()
        const liveKeys = new Set()
        for (const workspace of registry.list()) {
          liveIds.add(String(workspace.id))
          liveKeys.add(storageKey(String(workspace.id)))
        }
        const stale = []
        for (const key of workspaceTable.keys()) {
          if (!liveKeys.has(key)) stale.push(key)
        }
        const staleApplied = []
        for (const [key, record] of appliedByKey) {
          if (!liveIds.has(record.workspaceId)) {
            appliedByKey.delete(key)
            staleApplied.push(key)
          }
        }
        if (stale.length > 0) await workspaceTable.deleteMany(stale)
        if (staleApplied.length > 0) await appliedTable.deleteMany(staleApplied)
        cleanupDone = true
      } catch (error) {
        logWarn(`failed to remove stale remembered models: ${String(error)}`)
      } finally {
        cleanupScheduled = false
        if (cleanupForcePending) {
          cleanupForcePending = false
          scheduleCleanup(true)
        }
      }
    })
  }

  /** Warm catalog validation for every remembered model at startup. */
  const warmStoredSelections = () => {
    try {
      for (const [, stored] of workspaceTable.entries()) {
        const selection = normalizeSelection(stored)
        if (selection !== undefined) warmCatalog(selection)
      }
    } catch (error) {
      logWarn(`failed to read stored model selections: ${String(error)}`)
    }
  }

  ctx.on('session/event', (session, event) => {
    if (!active) return
    try {
      if (event === null || typeof event !== 'object') return
      const type = event.type
      if (type === 'model/selection') {
        // Our own application is recorded separately; the workspace already
        // holds this selection.
        if (applyingSessions.has(session)) return
        forgetApplied(session.id)
        const selection = selectionFromSessionEvent(event)
        if (selection === undefined) return
        const registry = ctx.get('workspaceRegistry')
        if (registry === undefined) return
        const workspace = registry.resolveBySession(session.id)
        if (workspace === undefined) return
        saveSelection(workspace.id, selection)
        scheduleCleanup()
        return
      }
      if (type === 'request/header') {
        const applied = readApplied(session.id)
        const selection = selectionFromSessionEvent(event)
        if (selection === undefined) return
        const registry = ctx.get('workspaceRegistry')
        if (registry === undefined) return
        const workspace = registry.resolveBySession(session.id)
        if (workspace === undefined) return
        const state = readSessionState(session)
        if (state === undefined || !hasRecordedSelection(state)) return
        if (!selectionMatchesState(state, selection)) return
        // A session that used a plugin-applied choice must not overwrite a
        // newer remembered model when its catalog validation was too late.
        if (isPluginAppliedSelection(state, applied?.selection ?? null)) return
        saveSelection(workspace.id, selection)
        scheduleCleanup()
      }
    } catch (error) {
      logWarn(`failed to observe session event: ${String(error)}`)
    }
  })

  ctx.on('agent/created', ({ agent, source }) => {
    if (!active) return
    try {
      // A fresh Session is attached to its Workspace after agent/created, so
      // this path applies only to already-attached resumes. Attach-time
      // application comes from domain/changed, and inbox/inserted covers
      // reused blank Sessions. Catalog validation is never awaited here.
      const registry = ctx.get('workspaceRegistry')
      if (registry === undefined) return
      scheduleCleanup()
      const workspace = registry.resolveBySession(agent.id)
      if (workspace === undefined) return
      const eligible = isEligibleForMemory(agent.session)
      if (!canApplyOnCreated(source, eligible)) return
      scheduleApply(agent, workspace.id)
    } catch (error) {
      logWarn(`failed to initialize model for session '${String(agent.id)}': ${String(error)}`)
    }
  })

  ctx.on('agent/inbox/inserted', ({ agent }) => {
    if (!active) return
    try {
      const registry = ctx.get('workspaceRegistry')
      if (registry === undefined) return
      const workspace = registry.resolveBySession(agent.id)
      if (workspace === undefined) return
      scheduleCleanup()
      scheduleApply(agent, workspace.id)
    } catch (error) {
      logWarn(`failed to prepare model for session '${String(agent.id)}': ${String(error)}`)
    }
  })

  ctx.on('domain/changed', (change) => {
    if (!active) return
    try {
      const deletedId = workspaceDeleteFromChange(change)
      if (deletedId !== undefined) {
        deleteMemory(deletedId)
        return
      }
      const put = workspacePutFromChange(change)
      if (put === undefined) return
      scheduleCleanup()
      const selection = readMemory(put.workspaceId)
      if (selection === undefined) return
      warmCatalog(selection)
      const agents = ctx.get('agents')
      if (agents === undefined) return
      for (const sessionId of put.sessionIds) {
        const agent = agents.get(sessionId)
        if (agent === undefined) continue
        scheduleApply(agent, put.workspaceId)
      }
    } catch (error) {
      logWarn(`failed to observe workspace change: ${String(error)}`)
    }
  })

  ctx.on('workspace/session-deleted', (request) => {
    if (!active) return
    try {
      for (const sessionId of deletedSessionIds(request)) forgetApplied(sessionId)
    } catch (error) {
      logWarn(`failed to clear deleted session state: ${String(error)}`)
    }
  })

  // Re-run cleanup whenever the Workspace registry becomes available or
  // reloads, and also attempt it immediately when it is already active.
  ctx.inject(['workspaceRegistry'], (workspaceCtx) => {
    scheduleCleanup(true, workspaceCtx.workspaceRegistry)
  })
  scheduleCleanup()
  warmStoredSelections()
}
