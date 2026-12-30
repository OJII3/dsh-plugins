import { HostError, toHostError } from '../protocol/errors.js'
import { AGGREGATE_CACHE_MS } from '../protocol/contracts.js'
import type { AggregateBody, HostView, NormalizedSession, NotificationItem, VisibleSession } from '../protocol/contracts.js'
import { MAX_OUTPUT_SESSIONS } from './constants.js'
import { normalizeSessionRow } from './util.js'
import type { HostEntry, Monitor, ReadState } from './types.js'

export interface AggregateDeps {
  now: () => number
  refreshHosts: () => Promise<void>
  listHosts: () => HostEntry[]
  getMonitor: (id: string) => Monitor | undefined
  sessionsFor: (monitor: Monitor, signal: AbortSignal) => Promise<unknown[]>
}

export interface AggregateModule {
  invalidate(): void
  onInvalidate(listener: () => void): () => void
  aggregate(): Promise<AggregateBody>
  hostViews(): HostView[]
  dispose(): void
}

export function createAggregate(deps: AggregateDeps): AggregateModule {
  const { now } = deps
  let aggregateCache: { at: number; body: AggregateBody } | null = null
  let aggregateInFlight: Promise<AggregateBody> | null = null
  const listeners = new Set<() => void>()

  function invalidate(): void {
    aggregateCache = null
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // A subscriber failure stays with the subscriber.
      }
    }
  }

  function onInvalidate(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  async function computeAggregate(): Promise<AggregateBody> {
    await deps.refreshHosts()
    const currentHosts = [...deps.listHosts()]
    const entries = await Promise.all(currentHosts.map(async (host) => {
      const monitor = deps.getMonitor(host.id)
      if (monitor === undefined) {
        return { host, rows: [], error: new HostError('unreachable', 'monitor unavailable') }
      }
      const signal = AbortSignal.any([monitor.abort, AbortSignal.timeout(20000)])
      try {
        const rows = await deps.sessionsFor(monitor, signal)
        return { host, rows, error: null }
      } catch (error) {
        return { host, rows: [], error: toHostError(error) }
      }
    }))
    const sessions: VisibleSession[] = []
    const notifications: NotificationItem[] = []
    const hostViews: HostView[] = []
    for (const { host, rows, error } of entries) {
      const monitor = deps.getMonitor(host.id)
      const normalized: NormalizedSession[] = []
      for (const row of rows) {
        const item = normalizeSessionRow(row, host.id)
        if (item !== null) normalized.push(item)
      }
      const byId = new Map(normalized.map(item => [item.sessionId, item] as const))
      const states: Map<string, ReadState> = monitor?.records ?? new Map()
      for (const item of normalized) {
        const state = states.get(item.sessionId)
        if (state === undefined) continue
        const unread = state.manualUnread || state.completedTurn > state.readTurn
        item.unread = unread
        item.failed = unread && state.failed
      }
      const visible: VisibleSession[] = normalized
        .filter(item => item.origin !== 'subagent' && item.origin !== 'side' && !item.blank)
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .slice(0, MAX_OUTPUT_SESSIONS)
        .map(item => ({ ...item, hostName: host.name, hostUrl: host.url }))
      sessions.push(...visible)
      if (error === null && monitor?.notifications === 'ok') {
        for (const state of states.values()) {
          const unread = state.manualUnread || state.completedTurn > state.readTurn
          if (!unread) continue
          const item = byId.get(state.sessionId)
          if (item === undefined || item.origin === 'subagent' || item.blank) continue
          notifications.push({
            hostId: host.id,
            hostName: host.name,
            hostUrl: host.url,
            sessionId: state.sessionId,
            title: item.title,
            kind: state.failed ? 'failed' : 'completed',
            completedTurn: state.completedTurn,
            updatedAt: item.updatedAt,
          })
        }
      }
      hostViews.push({
        id: host.id,
        name: host.name,
        url: host.url,
        status: error === null ? 'ok' : 'error',
        error: error === null ? null : { code: error.code, detail: error.detail },
        notifications: monitor?.notifications ?? 'pending',
        notificationsError: monitor?.notificationsError instanceof HostError
          ? { code: monitor.notificationsError.code, detail: monitor.notificationsError.detail }
          : null,
      })
    }
    sessions.sort((left, right) => right.updatedAt - left.updatedAt)
    notifications.sort((left, right) => right.updatedAt - left.updatedAt)
    return { fetchedAt: now(), hosts: hostViews, sessions, notifications }
  }

  async function aggregate(): Promise<AggregateBody> {
    const cached = aggregateCache
    if (cached !== null && now() - cached.at < AGGREGATE_CACHE_MS) return cached.body
    if (aggregateInFlight !== null) return aggregateInFlight
    let pending: Promise<AggregateBody>
    pending = computeAggregate()
      .then((body) => {
        aggregateCache = { at: now(), body }
        return body
      })
      .finally(() => {
        if (aggregateInFlight === pending) aggregateInFlight = null
      })
    aggregateInFlight = pending
    return pending
  }

  function hostViews(): HostView[] {
    // service.hosts() reports monitor/notification state; computeAggregate reports the session list fetch state.
    return deps.listHosts().map((host) => {
      const monitor = deps.getMonitor(host.id)
      const notifications = monitor?.notifications ?? 'pending'
      const notificationsError = monitor?.notificationsError instanceof HostError
        ? { code: monitor.notificationsError.code, detail: monitor.notificationsError.detail }
        : null
      const status = monitor === undefined || notifications === 'error' ? 'error' : 'ok'
      const error = monitor === undefined
        ? { code: 'unreachable', detail: 'monitor unavailable' }
        : (notifications === 'error' ? notificationsError : null)
      return {
        id: host.id,
        name: host.name,
        url: host.url,
        status,
        error,
        notifications,
        notificationsError,
      }
    })
  }

  function dispose(): void {
    aggregateCache = null
    aggregateInFlight = null
    listeners.clear()
  }

  return {
    invalidate,
    onInvalidate,
    aggregate,
    hostViews,
    dispose,
  }
}
