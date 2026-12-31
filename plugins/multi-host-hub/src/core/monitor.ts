import { HostError, followSessionStatus, toHostError } from '../remote-host/api.js'
import type { StatusStream } from '../remote-host/api.js'
import { MAX_READ_RECORDS } from './constants.js'
import { isRecord, normalizeReadState, sleep } from './util.js'
import type { HostEntry, Monitor, ReadState } from './types.js'

export interface MonitorDeps {
  fetchImpl: typeof fetch
  authFor: (host: HostEntry, signal: AbortSignal | undefined, forceAccess?: boolean) => Promise<{ dshToken: string; accessToken: string }>
  cookieFor: (host: HostEntry, auth: { dshToken: string; accessToken: string }, signal: AbortSignal | undefined) => Promise<string>
  invalidateDshCookie: (hostId: string, cookie?: string) => Promise<void>
  onCompleted?: (completion: {
    hostId: string
    sessionId: string
    completedTurn: number
    failed: boolean
  }) => void
}

export interface MonitorModule {
  get(id: string): Monitor | undefined
  has(id: string): boolean
  list(): Monitor[]
  start(host: HostEntry): Monitor
  stop(id: string): void
  stopAll(): void
}

export function createMonitor(deps: MonitorDeps): MonitorModule {
  const monitors = new Map<string, Monitor>()

  function markAccessRefresh(monitor: Monitor): void {
    monitor.forceAccess = true
  }

  function startMonitor(host: HostEntry): Monitor {
    const controller = new AbortController()
    const monitor: Monitor = {
      host,
      abort: controller.signal,
      controller,
      stopped: false,
      records: new Map(),
      notifications: 'pending',
      notificationsError: null,
      stream: null,
      forceAccess: false,
      stop: () => {},
    }
    monitor.stop = () => {
      if (monitor.stopped) return
      monitor.stopped = true
      controller.abort()
      try {
        monitor.stream?.cancel()
      } catch {}
    }
    monitors.set(host.id, monitor)
    void runStatusMonitor(monitor)
    return monitor
  }

  function applyStatusItem(monitor: Monitor, value: unknown): void {
    if (!isRecord(value)) return
    if (value.type === 'baseline') {
      const next = new Map<string, ReadState>()
      if (Array.isArray(value.items)) {
        for (const item of value.items.slice(0, MAX_READ_RECORDS)) {
          const state = normalizeReadState(item)
          if (state !== null) next.set(state.sessionId, state)
        }
      }
      monitor.records = next
      monitor.notifications = 'ok'
      monitor.notificationsError = null
    } else if (value.type === 'changed') {
      const state = normalizeReadState(value.state)
      if (state === null) return
      const previous = monitor.records.get(state.sessionId)
      monitor.records.set(state.sessionId, state)
      if (state.completedTurn > (previous?.completedTurn ?? 0)) {
        deps.onCompleted?.({
          hostId: monitor.host.id,
          sessionId: state.sessionId,
          completedTurn: state.completedTurn,
          failed: state.failed,
        })
      }
      if (monitor.records.size > MAX_READ_RECORDS) {
        const oldest = monitor.records.keys().next()
        if (!oldest.done && oldest.value !== undefined) monitor.records.delete(oldest.value)
      }
      monitor.notifications = 'ok'
      monitor.notificationsError = null
    }
  }

  async function runStatusMonitor(monitor: Monitor): Promise<void> {
    let attempt = 0
    while (!monitor.stopped) {
      let stream: StatusStream | null = null
      let cookie: string | undefined
      try {
        const forceAccess = monitor.forceAccess === true
        monitor.forceAccess = false
        const auth = await deps.authFor(monitor.host, monitor.abort, forceAccess)
        cookie = await deps.cookieFor(monitor.host, auth, monitor.abort)
        if (monitor.stopped) break
        stream = await followSessionStatus(monitor.host.url, auth, cookie, monitor.abort)
        monitor.stream = stream
        let resolveDone: () => void = () => {}
        const done = new Promise<void>((resolve) => { resolveDone = resolve })
        let ended = false
        stream.on('item', (value) => {
          applyStatusItem(monitor, value)
          if (monitor.notifications === 'ok') attempt = 0
        })
        stream.on('error', (error) => {
          monitor.notifications = 'error'
          monitor.notificationsError = toHostError(error)
          resolveDone()
        })
        stream.on('end', () => {
          ended = true
          resolveDone()
        })
        stream.on('close', () => resolveDone())
        await done
        if (!monitor.stopped && monitor.notifications !== 'error') {
          monitor.notifications = 'error'
          monitor.notificationsError = new HostError('unreachable', ended ? 'status stream ended' : 'status stream disconnected')
        }
      } catch (error) {
        const failure = toHostError(error)
        if (failure.accessRefresh) markAccessRefresh(monitor)
        if (cookie !== undefined && (failure.refresh || failure.code === 'auth-failed')) {
          await deps.invalidateDshCookie(monitor.host.id, cookie)
        }
        if (!monitor.stopped) {
          monitor.notifications = 'error'
          monitor.notificationsError = failure
        }
      } finally {
        monitor.stream = null
        try {
          stream?.cancel()
        } catch {}
      }
      if (monitor.stopped) break
      attempt = Math.min(attempt + 1, 5)
      await sleep(Math.min(30000, 2000 * 2 ** (attempt - 1)), monitor.abort)
    }
  }

  function stop(id: string): void {
    const monitor = monitors.get(id)
    if (monitor === undefined) return
    monitor.stop()
    monitors.delete(id)
  }

  function stopAll(): void {
    for (const monitor of monitors.values()) monitor.stop()
    monitors.clear()
  }

  return {
    get: id => monitors.get(id),
    has: id => monitors.has(id),
    list: () => [...monitors.values()],
    start: startMonitor,
    stop,
    stopAll,
  }
}
