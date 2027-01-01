import { createHash } from 'node:crypto'
import type { PushSubscriptionJson } from './shared.ts'
import type { Logger, PushSubscriptionStore, VapidKeyStore } from './store.ts'
import {
  generateVapidKeys,
  sendPush,
  type PushSendResult,
  type VapidKeys,
} from './web-push.ts'

export type InputKind = 'approval' | 'question' | 'input'

export type NotificationEvent =
  | { kind: 'turn'; failed: boolean }
  | { kind: 'input'; interactionKind: InputKind }
  | { kind: 'test' }

export interface NotificationDraft {
  sessionId: string
  sessionTitle: string | undefined
  event: NotificationEvent
}

export interface DeliveryReport {
  sent: number
  total: number
}

type CopyKey =
  | 'turnCompleted'
  | 'turnFailed'
  | 'approval'
  | 'question'
  | 'input'
  | 'test'
  | 'fallbackTitle'

const COPY: Record<'en' | 'ja', Record<CopyKey, string>> = {
  en: {
    turnCompleted: 'Turn completed',
    turnFailed: 'Turn failed',
    approval: 'Approval requested',
    question: 'Question waiting',
    input: 'Input requested',
    test: 'Test notification',
    fallbackTitle: 'DeepSeek Harness',
  },
  ja: {
    turnCompleted: 'ターンが完了しました',
    turnFailed: 'ターンが失敗しました',
    approval: '承認が求められています',
    question: '回答が求められています',
    input: '入力が求められています',
    test: 'テスト通知',
    fallbackTitle: 'DeepSeek Harness',
  },

}

const MAX_PUSH_PAYLOAD_BYTES = 3993
const MAX_TAG_BYTES = 128

export type PushSender = (
  subscription: PushSubscriptionJson,
  payload: string,
  keys: VapidKeys,
  subject: string,
  ttlSeconds: number,
  timeoutMs: number,
) => Promise<PushSendResult>

export interface NotificationServiceOptions {
  store: PushSubscriptionStore
  vapid: VapidKeyStore
  subject: string
  ttlSeconds: number
  titleMaxBytes: number
  timeoutMs: number
  logger: Logger
  send?: PushSender
}

function copyFor(locale: string): Record<CopyKey, string> {
  const language = locale.toLowerCase().split('-')[0]
  if (language === 'ja') return COPY.ja
  return COPY.en
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let retained = ''
  let bytes = 0
  for (const character of text) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > maxBytes) break
    retained += character
    bytes += size
  }
  return retained
}

function tagFor(sessionId: string): string {
  const plain = `dsh-session-${sessionId}`
  if (Buffer.byteLength(plain, 'utf8') <= MAX_TAG_BYTES) return plain
  const digest = createHash('sha256').update(sessionId).digest('base64url').slice(0, 32)
  return `dsh-session-${digest}`
}

function bodyFor(event: NotificationEvent, copy: Record<CopyKey, string>): string {
  if (event.kind === 'turn') return event.failed ? copy.turnFailed : copy.turnCompleted
  if (event.kind === 'test') return copy.test
  if (event.interactionKind === 'approval') return copy.approval
  if (event.interactionKind === 'question') return copy.question
  return copy.input
}

/** Build one Web Push JSON payload within the 3993-byte plaintext limit. */
export function buildPayload(
  draft: NotificationDraft,
  locale: string,
  titleMaxBytes: number,
): string | undefined {
  const copy = copyFor(locale)
  const body = bodyFor(draft.event, copy)
  const sessionId = draft.sessionId
  const tag = tagFor(sessionId)
  const fallbackTitle = copy.fallbackTitle
  let titleSource = draft.sessionTitle?.trim() ?? ''
  if (titleSource === '') titleSource = fallbackTitle
  const titleBudget = Math.max(1, Math.min(titleMaxBytes, MAX_PUSH_PAYLOAD_BYTES))
  let title = truncateUtf8(titleSource, titleBudget)
  if (title === '') title = truncateUtf8(fallbackTitle, titleBudget)
  let payload: { version: number; sessionId: string; title: string; body: string; tag: string; test?: boolean }
    = draft.event.kind === 'test'
      ? { version: 1, sessionId, title, body, tag, test: true }
      : { version: 1, sessionId, title, body, tag }
  let json = JSON.stringify(payload)
  while (Buffer.byteLength(json, 'utf8') > MAX_PUSH_PAYLOAD_BYTES && title.length > 0) {
    title = truncateUtf8(title, Math.max(0, Buffer.byteLength(title, 'utf8') - 8))
    payload = { ...payload, title }
    json = JSON.stringify(payload)
  }
  return Buffer.byteLength(json, 'utf8') > MAX_PUSH_PAYLOAD_BYTES ? undefined : json
}

export class NotificationService {
  private readonly pending = new Set<Promise<unknown>>()
  private closing = false

  constructor(private readonly options: NotificationServiceOptions) {}

  async deliver(draft: NotificationDraft): Promise<number> {
    try {
      return (await this.deliverDetailed(draft)).sent
    } catch (error) {
      this.options.logger.warn(`pwa-push: push delivery is unavailable (${error instanceof Error ? error.name : 'unknown'})`)
      return 0
    }
  }

  async deliverDetailed(draft: NotificationDraft): Promise<DeliveryReport> {
    if (this.closing) return { sent: 0, total: 0 }
    const keys: VapidKeys = await this.options.vapid.loadOrCreate(generateVapidKeys)
    const subscriptions = await this.options.store.load()
    const stale: string[] = []
    const live = subscriptions.filter((subscription) => {
      if (subscription.vapid !== undefined && subscription.vapid !== keys.publicKey) {
        stale.push(subscription.endpoint)
        return false
      }
      return true
    })
    if (stale.length > 0) {
      try {
        await this.options.store.prune(stale)
      } catch (error) {
        this.options.logger.warn(`pwa-push: stale subscriptions could not be pruned (${error instanceof Error ? error.name : 'unknown'})`)
      }
    }
    if (live.length === 0) return { sent: 0, total: 0 }
    const send = this.options.send ?? sendPush
    const dead: string[] = []
    let sent = 0
    await Promise.all(live.map(async (subscription) => {
      const payload = buildPayload(draft, subscription.locale, this.options.titleMaxBytes)
      if (payload === undefined) {
        this.options.logger.warn('pwa-push: notification payload exceeds the Web Push size limit')
        return
      }
      const result = await send(
        subscription,
        payload,
        keys,
        this.options.subject,
        this.options.ttlSeconds,
        this.options.timeoutMs,
      )
      if (result.ok) {
        sent += 1
        return
      }
      if (result.status === 404 || result.status === 410) {
        dead.push(subscription.endpoint)
        return
      }
      this.options.logger.warn(result.status === undefined
        ? `pwa-push: push delivery failed (${result.error ?? 'request failed'})`
        : `pwa-push: push delivery failed with status ${result.status}`)
    }))
    if (dead.length > 0) {
      try {
        await this.options.store.prune(dead)
      } catch (error) {
        this.options.logger.warn(`pwa-push: expired subscriptions could not be pruned (${error instanceof Error ? error.name : 'unknown'})`)
      }
    }
    return { sent, total: live.length }
  }

  deliverInBackground(draft: NotificationDraft): void {
    const task = this.deliver(draft).catch((error: unknown) => {
      this.options.logger.warn(`pwa-push: delivery failed (${error instanceof Error ? error.name : 'unknown'})`)
    })
    const tracked = task.finally(() => { this.pending.delete(tracked) })
    this.pending.add(tracked)
  }

  async sendTest(): Promise<DeliveryReport> {
    return this.deliverDetailed({
      sessionId: 'pwa-push-test',
      sessionTitle: 'DeepSeek Harness',
      event: { kind: 'test' },
    })
  }

  async shutdown(): Promise<void> {
    this.closing = true
    await Promise.allSettled([...this.pending])
  }
}
