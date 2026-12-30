/** Local main-agent turn completion and input-request triggers. */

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

/** Observes local Session events and emits one notification per finished agent interval or pending input. */
export class LocalNotificationTriggers {
  private readonly running = new Set<string>()
  private readonly lastTurnFailed = new Map<string, boolean>()
  private readonly inputs = new Map<string, InputState>()

  constructor(private readonly options: LocalTriggerOptions) {}

  onTurnEnd(sessionId: string, failed: boolean): void {
    this.lastTurnFailed.set(sessionId, failed)
  }

  onAgentStatus(session: SessionLike, status: string): void {
    if (session.header.origin === 'subagent') return
    if (status === 'running') {
      this.running.add(session.id)
      return
    }
    if (status !== 'idle' || !this.running.delete(session.id)) return
    const failed = this.lastTurnFailed.get(session.id) ?? false
    this.lastTurnFailed.delete(session.id)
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
