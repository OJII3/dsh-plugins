import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/types'
import { ROUTE_PATHS } from '../protocol/routes.js'
import { requestJson } from './api.js'
import { useEffect, useState } from './react.js'
import { isObject } from './util.js'

export interface HostListEntry {
  id: string
  name: string
  url: string
  oauth: HostOAuth
}

export interface HostOAuth {
  connected: boolean
  expiresAt: number | null
}

export interface AggregateHost {
  id: string
  name?: string
  url?: string
  status?: string
  error?: { code?: string; detail?: string } | null
  notifications?: string
  notificationsError?: { code?: string; detail?: string } | null
  [key: string]: any
}

export interface Session extends Pick<SessionSummary, 'sessionId' | 'updatedAt' | 'running' | 'blank'> {
  hostId: string
  title?: string | null
  cwd?: string | null
  origin?: SessionSummary['origin'] | null
  unread?: boolean
  failed?: boolean
  hostName?: string
  hostUrl?: string
  [key: string]: any
}

export interface NotificationItem {
  hostId: string
  sessionId: string
  hostName?: string
  hostUrl?: string
  title?: string | null
  kind?: string
  completedTurn?: number
  updatedAt: number
  [key: string]: any
}

export interface Aggregate {
  fetchedAt: number | null
  hosts: AggregateHost[]
  sessions: Session[]
  notifications: NotificationItem[]
}

export interface RemoteGroup {
  key: string
  label: string
  cwd: string | null
  sessions: Session[]
  latest: number
}

export interface HubSnapshot {
  hosts: HostListEntry[]
  hostsLoaded: boolean
  aggregate: Aggregate | null
  loading: boolean
  refreshing: boolean
  loadError: string | null
  remoteSession: { hostId: string; sessionId: string } | null
  transportStale: boolean
}

export interface HubStore {
  getSnapshot: () => HubSnapshot
  subscribe: (listener: () => void) => () => void
  refresh: (quiet?: boolean) => Promise<boolean>
  openRemoteSession: (hostId: string, sessionId: string) => void
  closeRemoteSession: () => void
  markTransportStale: () => void
}

export const EMPTY_HUB_SNAPSHOT: HubSnapshot = {
  hosts: [],
  hostsLoaded: false,
  aggregate: null,
  loading: true,
  refreshing: false,
  loadError: null,
  remoteSession: null,
  transportStale: false,
}

export function normalizeHostList(data: unknown): HostListEntry[] | null {
  if (!isObject(data) || !Array.isArray(data.hosts)) return null
  const hosts: HostListEntry[] = []
  for (const host of data.hosts) {
    if (!isObject(host) || typeof host.id !== 'string' || typeof host.name !== 'string' || typeof host.url !== 'string') continue
    const oauth = isObject(host.oauth)
      ? {
        connected: host.oauth.connected === true,
        expiresAt: typeof host.oauth.expiresAt === 'number' && Number.isFinite(host.oauth.expiresAt) ? host.oauth.expiresAt : null,
      }
      : { connected: false, expiresAt: null }
    hosts.push({ id: host.id, name: host.name, url: host.url, oauth })
  }
  return hosts
}

export function normalizeAggregate(data: unknown): Aggregate | null {
  if (!isObject(data) || !Array.isArray(data.hosts) || !Array.isArray(data.sessions) || !Array.isArray(data.notifications)) return null
  return {
    fetchedAt: typeof data.fetchedAt === 'number' && Number.isFinite(data.fetchedAt) ? data.fetchedAt : null,
    hosts: data.hosts.filter((host: any) => isObject(host) && typeof host.id === 'string'),
    sessions: data.sessions.filter((session: any) => isObject(session) && typeof session.sessionId === 'string' && typeof session.hostId === 'string'),
    notifications: data.notifications.filter((item: any) => isObject(item) && typeof item.sessionId === 'string' && typeof item.hostId === 'string'),
  }
}

export function createHubStore(): HubStore {
  let state: HubSnapshot = { ...EMPTY_HUB_SNAPSHOT }
  const listeners = new Set<() => void>()
  let seq = 0
  let inFlight: Promise<boolean> | null = null
  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // A broken subscriber must not stop the remaining ones.
      }
    }
  }
  const update = (patch: Partial<HubSnapshot>) => {
    state = { ...state, ...patch }
    emit()
  }
  const getSnapshot = () => state
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  const refresh = (quiet = false): Promise<boolean> => {
    if (quiet === true && inFlight !== null) return inFlight
    const current = ++seq
    if (quiet !== true) update({ refreshing: true })
    let promise: Promise<boolean> | null = null
    const run = async (): Promise<boolean> => {
      try {
        const [hostsResult, aggregateResult] = await Promise.all([requestJson(ROUTE_PATHS.hosts), requestJson(ROUTE_PATHS.aggregate)] as const)
        if (current !== seq) return false
        const nextHosts = hostsResult.ok ? normalizeHostList(hostsResult.data) : null
        const nextAggregate = aggregateResult.ok ? normalizeAggregate(aggregateResult.data) : null
        if (nextHosts === null || nextAggregate === null) {
          const failed = !hostsResult.ok ? hostsResult : !aggregateResult.ok ? aggregateResult : null
          throw new Error(failed !== null ? `HTTP ${failed.status}` : 'unexpected hub response')
        }
        state = { ...state, hosts: nextHosts, aggregate: nextAggregate, hostsLoaded: true, loadError: null, loading: false, refreshing: false }
        emit()
        return true
      } catch (error) {
        if (current !== seq) return false
        state = { ...state, loadError: error instanceof Error ? error.message : String(error), loading: false, refreshing: false }
        emit()
        return false
      } finally {
        if (inFlight === promise) inFlight = null
      }
    }
    promise = run()
    inFlight = promise
    return promise
  }
  const openRemoteSession = (hostId: string, sessionId: string) => {
    if (typeof hostId !== 'string' || hostId === '' || typeof sessionId !== 'string' || sessionId === '') return
    update({ remoteSession: { hostId, sessionId } })
  }
  const closeRemoteSession = () => {
    if (state.remoteSession === null) return
    update({ remoteSession: null })
  }
  const markTransportStale = () => {
    if (state.transportStale) return
    update({ transportStale: true })
  }
  return { getSnapshot, subscribe, refresh, openRemoteSession, closeRemoteSession, markTransportStale }
}

export function useHubData(store: HubStore | undefined): HubSnapshot {
  const [snapshot, setSnapshot] = useState<HubSnapshot>(() => (store ? store.getSnapshot() : EMPTY_HUB_SNAPSHOT))
  useEffect(() => {
    if (!store) return undefined
    let cancelled = false
    const sync = () => {
      if (!cancelled) setSnapshot(store.getSnapshot())
    }
    const unsubscribe = typeof store.subscribe === 'function' ? store.subscribe(sync) : () => {}
    sync()
    void store.refresh(false)
    const tick = () => {
      if (!cancelled && typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void store.refresh(true)
      }
    }
    const timer = setInterval(tick, 15000)
    const onVisibility = () => { tick() }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      if (typeof unsubscribe === 'function') unsubscribe()
      clearInterval(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [store])
  return snapshot
}
