import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { InputKind, NotificationDraft } from './notify.ts'
import { isRecord, virtualSessionId, type HostRef } from './shared.ts'
import type { Logger } from './store.ts'

export interface SessionCompletion {
  hostId: string
  sessionId: string
  completedTurn: number
  failed: boolean
}

export interface StatusStream {
  on(event: 'item' | 'error' | 'end' | 'close', handler: (value?: unknown) => void): void
  cancel(): void
}

export interface HubRemote {
  listSessions(signal?: AbortSignal): Promise<unknown[]>
  openEvents(connectionId: string, signal?: AbortSignal): Promise<StatusStream>
}

export interface HubService {
  hosts(): HostRef[]
  refreshHosts?(): Promise<void>
  onInvalidate?(listener: () => void): () => void
  onSessionCompleted?(listener: (completion: SessionCompletion) => void): () => void
  remote(hostId: string): HubRemote | null
}

interface SessionInfo {
  origin?: string
  blank: boolean
  title?: string
  cwd?: string
}

interface WatcherEntry {
  controller: AbortController
  stream: StatusStream | null
  stopped: boolean
}

export interface HubNotificationOptions {
  hub: HubService
  notify(draft: NotificationDraft): void
  logger: Logger
  inputDelayMs: number
}

const SUMMARY_TTL_MS = 30_000
const RECONCILE_INTERVAL_MS = 60_000
const SEEN_INPUT_TTL_MS = 10 * 60_000
const LIST_TIMEOUT_MS = 10_000

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

function cancelStream(stream: StatusStream | null | undefined): void {
  try {
    stream?.cancel()
  } catch {}
}

function describeWatcherError(error: unknown): string {
  let detail = ''
  if (error instanceof Error) {
    detail = error.message === '' ? error.name : `${error.name}: ${error.message}`
  } else if (typeof error === 'string') {
    detail = error
  } else if (isRecord(error)) {
    const name = typeof error.name === 'string' ? error.name : ''
    const message = typeof error.message === 'string' ? error.message : ''
    detail = message === '' ? name : name === '' ? message : `${name}: ${message}`
  }
  detail = detail.replace(/\s+/gu, ' ').trim()
  if (detail === '') return 'event stream failed'
  return detail.length > 120 ? detail.slice(0, 120) : detail
}

function parseSessionInfo(row: unknown): { sessionId: string; info: SessionInfo } | undefined {
  if (!isRecord(row)) return undefined
  const sessionId = typeof row.sessionId === 'string' ? row.sessionId : ''
  if (sessionId === '') return undefined
  const origin = typeof row.origin === 'string' ? row.origin : undefined
  const cwd = typeof row.cwd === 'string' && row.cwd !== '' ? row.cwd : undefined
  const projections = isRecord(row.projections) ? row.projections : undefined
  const values = projections !== undefined && isRecord(projections.values) ? projections.values : undefined
  const title = values !== undefined && typeof values.title === 'string' && values.title.trim() !== ''
    ? values.title.trim()
    : undefined
  return {
    sessionId,
    info: { ...(origin === undefined ? {} : { origin }), blank: row.blank === true, ...(title === undefined ? {} : { title }), ...(cwd === undefined ? {} : { cwd }) },
  }
}

export class HubNotificationBridge {
  private readonly watchers = new Map<string, WatcherEntry>()
  private readonly inputTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly seenInputs = new Map<string, number>()
  private readonly cancelledInputs = new Map<string, number>()
  private readonly summaries = new Map<string, { at: number; sessions: Map<string, SessionInfo> }>()
  private readonly watcherErrors = new Map<string, string>()
  private stopCompleted: (() => void) | undefined
  private stopInvalidate: (() => void) | undefined
  private interval: ReturnType<typeof setInterval> | undefined
  private stopped = false

  constructor(private readonly options: HubNotificationOptions) {}

  start(): void {
    if (this.stopped) return
    this.stopCompleted = this.options.hub.onSessionCompleted?.((completion) => {
      void this.onCompleted(completion)
    })
    this.stopInvalidate = this.options.hub.onInvalidate?.(() => {
      this.summaries.clear()
      void this.reconcile()
    })
    this.interval = setInterval(() => { void this.reconcile() }, RECONCILE_INTERVAL_MS)
    ;(this.interval as { unref?: () => void }).unref?.()
    const refresh = this.options.hub.refreshHosts?.()
    if (refresh !== undefined) {
      void refresh.then(() => this.reconcile(), () => this.reconcile())
    } else {
      void this.reconcile()
    }
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    if (this.interval !== undefined) clearInterval(this.interval)
    this.interval = undefined
    this.stopCompleted?.()
    this.stopCompleted = undefined
    this.stopInvalidate?.()
    this.stopInvalidate = undefined
    for (const hostId of [...this.watchers.keys()]) this.stopWatcher(hostId)
    for (const timer of this.inputTimers.values()) clearTimeout(timer)
    this.inputTimers.clear()
    this.seenInputs.clear()
    this.cancelledInputs.clear()
    this.summaries.clear()
    this.watcherErrors.clear()
  }

  private async reconcile(): Promise<void> {
    if (this.stopped) return
    const hosts = new Set(this.options.hub.hosts().map(host => host.id))
    for (const hostId of [...this.watchers.keys()]) {
      if (!hosts.has(hostId)) this.stopWatcher(hostId)
    }
    for (const hostId of hosts) {
      if (!this.watchers.has(hostId)) this.startWatcher(hostId)
    }
    this.pruneSeen()
  }

  private startWatcher(hostId: string): void {
    if (this.stopped || this.watchers.has(hostId)) return
    const entry: WatcherEntry = { controller: new AbortController(), stream: null, stopped: false }
    this.watchers.set(hostId, entry)
    void this.runWatcher(hostId, entry)
  }

  private stopWatcher(hostId: string): void {
    const entry = this.watchers.get(hostId)
    if (entry === undefined) return
    entry.stopped = true
    entry.controller.abort()
    cancelStream(entry.stream)
    this.watchers.delete(hostId)
  }

  private async runWatcher(hostId: string, entry: WatcherEntry): Promise<void> {
    let attempt = 0
    while (!entry.stopped && !this.stopped) {
      const remote = this.options.hub.remote(hostId)
      if (remote === null) break
      let stream: StatusStream | undefined
      try {
        stream = await remote.openEvents(randomUUID(), entry.controller.signal)
        if (entry.stopped || this.stopped) {
          cancelStream(stream)
          break
        }
        entry.stream = stream
        attempt = 0
        this.watcherErrors.delete(hostId)
        await new Promise<void>((resolve) => {
          let settled = false
          const finish = (): void => {
            if (settled) return
            settled = true
            entry.controller.signal.removeEventListener('abort', finish)
            resolve()
          }
          stream?.on('item', value => { this.onEventFrame(hostId, value) })
          stream?.on('error', (value) => {
            if (!entry.stopped && !this.stopped) this.reportWatcherError(hostId, value)
            finish()
          })
          stream?.on('end', finish)
          stream?.on('close', finish)
          if (entry.controller.signal.aborted) finish()
          else entry.controller.signal.addEventListener('abort', finish, { once: true })
        })
      } catch (error) {
        if (entry.stopped || this.stopped) break
        this.reportWatcherError(hostId, error)
      } finally {
        if (entry.stream === stream) entry.stream = null
        cancelStream(stream)
      }
      if (entry.stopped || this.stopped) break
      attempt = Math.min(attempt + 1, 5)
      await sleep(Math.min(30_000, 2_000 * 2 ** (attempt - 1)), entry.controller.signal)
    }
    if (this.watchers.get(hostId) === entry) this.watchers.delete(hostId)
  }

  private onEventFrame(hostId: string, value: unknown): void {
    if (this.stopped || !isRecord(value) || typeof value.type !== 'string') return
    if (value.type === 'cancel') {
      if (typeof value.eventId !== 'string') return
      const key = `${hostId}:${value.eventId}`
      this.cancelledInputs.set(key, Date.now())
      const timer = this.inputTimers.get(key)
      if (timer !== undefined) {
        clearTimeout(timer)
        this.inputTimers.delete(key)
      }
      return
    }
    if (value.type !== 'waterfall') return
    if (value.event !== 'approval/request' && value.event !== 'user-questions/request') return
    if (typeof value.eventId !== 'string' || value.eventId === '') return
    if (typeof value.agentId !== 'string' || value.agentId === '') return
    const key = `${hostId}:${value.eventId}`
    if (this.seenInputs.has(key)) return
    if (this.cancelledInputs.has(key)) return
    this.seenInputs.set(key, Date.now())
    const kind: InputKind = value.event === 'approval/request' ? 'approval' : 'question'
    void this.scheduleInput(hostId, value.agentId, key, kind)
  }

  private async scheduleInput(hostId: string, sessionId: string, key: string, kind: InputKind): Promise<void> {
    const info = await this.summaryFor(hostId, sessionId)
    if (info === undefined || info.origin === 'subagent' || info.blank || this.stopped) return
    if (this.cancelledInputs.has(key)) return
    const virtual = virtualSessionId(hostId, sessionId)
    if (virtual === '') return
    const timer = setTimeout(() => {
      this.inputTimers.delete(key)
      if (this.stopped) return
      this.options.notify({
        sessionId: virtual,
        sessionTitle: this.titleOf(info),
        event: { kind: 'input', interactionKind: kind },
      })
    }, this.options.inputDelayMs)
    this.inputTimers.set(key, timer)
  }

  private async onCompleted(completion: SessionCompletion): Promise<void> {
    if (this.stopped) return
    const info = await this.summaryFor(completion.hostId, completion.sessionId)
    if (info === undefined || info.origin === 'subagent' || info.blank || this.stopped) return
    const virtual = virtualSessionId(completion.hostId, completion.sessionId)
    if (virtual === '') return
    this.options.notify({
      sessionId: virtual,
      sessionTitle: this.titleOf(info),
      event: { kind: 'turn', failed: completion.failed },
    })
  }

  private async summaryFor(hostId: string, sessionId: string): Promise<SessionInfo | undefined> {
    if (this.stopped) return undefined
    let cache = this.summaries.get(hostId)
    if (cache === undefined || Date.now() - cache.at > SUMMARY_TTL_MS) {
      cache = await this.loadSummaries(hostId)
    }
    if (cache === undefined) return undefined
    if (cache.sessions.has(sessionId)) return cache.sessions.get(sessionId)
    const refreshed = await this.loadSummaries(hostId)
    return refreshed?.sessions.get(sessionId)
  }

  private async loadSummaries(hostId: string): Promise<{ at: number; sessions: Map<string, SessionInfo> } | undefined> {
    const remote = this.options.hub.remote(hostId)
    if (remote === null) return undefined
    try {
      const rows = await remote.listSessions(AbortSignal.timeout(LIST_TIMEOUT_MS))
      const sessions = new Map<string, SessionInfo>()
      for (const row of rows) {
        const parsed = parseSessionInfo(row)
        if (parsed !== undefined) sessions.set(parsed.sessionId, parsed.info)
      }
      const cache = { at: Date.now(), sessions }
      this.summaries.set(hostId, cache)
      return cache
    } catch (error) {
      this.options.logger.warn(`pwa-push: could not read sessions for ${hostId} (${error instanceof Error ? error.name : 'unknown'})`)
      return undefined
    }
  }

  private titleOf(info: SessionInfo): string | undefined {
    if (info.title !== undefined && info.title !== '') return info.title
    if (info.cwd !== undefined && info.cwd !== '') {
      const base = basename(info.cwd)
      if (base !== '') return base
    }
    return undefined
  }

  private reportWatcherError(hostId: string, error: unknown): void {
    const message = describeWatcherError(error)
    if (this.watcherErrors.get(hostId) === message) return
    this.watcherErrors.set(hostId, message)
    this.options.logger.warn(`pwa-push: remote input watcher for ${hostId} failed (${message})`)
  }

  private pruneSeen(): void {
    const cutoff = Date.now() - SEEN_INPUT_TTL_MS
    for (const [key, at] of this.seenInputs) {
      if (at < cutoff) this.seenInputs.delete(key)
    }
    for (const [key, at] of this.cancelledInputs) {
      if (at < cutoff) this.cancelledInputs.delete(key)
    }
  }
}
