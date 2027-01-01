import { randomUUID } from 'node:crypto'
import type { InputKind, NotificationDraft } from './notify.ts'

export interface SessionLike {
  id: string
  header: {
    origin?: string
    cwd?: string
  }
}

interface InputState {
  pending: Map<string, InputKind>
  timer?: ReturnType<typeof setTimeout>
  notified: boolean
}

export interface LocalTriggerOptions {
  notify(draft: NotificationDraft): void
  titleOf(session: SessionLike): string | undefined
  inputDelayMs: number
}

const SUPPRESSED_TURN_REASONS = new Set(['aborted', 'blocked', 'interrupted', 'forked'])

export class LocalNotificationTriggers {
  private readonly running = new Set<string>()
  private readonly lastTurnFailed = new Map<string, boolean>()
  private readonly suppressIdle = new Set<string>()
  private readonly inputs = new Map<string, InputState>()

  constructor(private readonly options: LocalTriggerOptions) {}

  onTurnEnd(session: SessionLike, reasonKind: string | undefined): void {
    if (session.header.origin === 'subagent') return
    const sessionId = session.id
    if (reasonKind !== undefined && SUPPRESSED_TURN_REASONS.has(reasonKind)) {
      this.suppressIdle.add(sessionId)
      this.lastTurnFailed.delete(sessionId)
      return
    }
    this.suppressIdle.delete(sessionId)
    this.lastTurnFailed.set(sessionId, reasonKind === 'error')
  }

  onAgentStatus(session: SessionLike, status: string): void {
    if (session.header.origin === 'subagent') return
    if (status === 'running') {
      this.suppressIdle.delete(session.id)
      this.lastTurnFailed.delete(session.id)
      this.running.add(session.id)
      return
    }
    if (status !== 'idle' || !this.running.delete(session.id)) return
    const suppressed = this.suppressIdle.delete(session.id)
    const failed = this.lastTurnFailed.get(session.id) ?? false
    this.lastTurnFailed.delete(session.id)
    if (suppressed) return
    this.options.notify({
      sessionId: session.id,
      sessionTitle: this.options.titleOf(session),
      event: { kind: 'turn', failed },
    })
  }

  observeInput<T>(session: SessionLike, kind: InputKind, next: () => Promise<T>): Promise<T> {
    if (session.header.origin === 'subagent') return next()
    const requestId = randomUUID()
    let state = this.inputs.get(session.id)
    if (state === undefined) {
      state = { pending: new Map(), notified: false }
      this.inputs.set(session.id, state)
    }
    state.pending.set(requestId, kind)
    if (state.timer === undefined && !state.notified) {
      const current = state
      current.timer = setTimeout(() => {
        current.timer = undefined
        if (current.pending.size === 0 || current.notified) return
        current.notified = true
        this.options.notify({
          sessionId: session.id,
          sessionTitle: this.options.titleOf(session),
          event: { kind: 'input', interactionKind: this.effectiveKind(current.pending) },
        })
      }, this.options.inputDelayMs)
    }
    const settle = (): void => {
      const current = this.inputs.get(session.id)
      if (current !== state) return
      current.pending.delete(requestId)
      if (current.pending.size > 0) return
      if (current.timer !== undefined) clearTimeout(current.timer)
      this.inputs.delete(session.id)
    }
    try {
      return Promise.resolve(next()).finally(settle)
    } catch (error) {
      settle()
      throw error
    }
  }

  forget(sessionId: string): void {
    this.running.delete(sessionId)
    this.lastTurnFailed.delete(sessionId)
    this.suppressIdle.delete(sessionId)
    const state = this.inputs.get(sessionId)
    if (state?.timer !== undefined) clearTimeout(state.timer)
    this.inputs.delete(sessionId)
  }

  dispose(): void {
    for (const state of this.inputs.values()) {
      if (state.timer !== undefined) clearTimeout(state.timer)
    }
    this.inputs.clear()
    this.running.clear()
    this.lastTurnFailed.clear()
    this.suppressIdle.clear()
  }

  private effectiveKind(pending: ReadonlyMap<string, InputKind>): InputKind {
    let kind: InputKind = 'input'
    for (const value of pending.values()) {
      if (value === 'approval') return 'approval'
      if (value === 'question') kind = 'question'
    }
    return kind
  }
}
