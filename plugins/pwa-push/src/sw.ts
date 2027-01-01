import { isRecord } from './shared.ts'

export interface PushPayload {
  sessionId: string
  title: string
  body: string
  tag: string
  test: boolean
}

export interface SwNotificationOptions {
  body: string
  tag: string
  renotify: boolean
  icon: string
  badge: string
  data: { sessionId: string; test: boolean }
}

export interface SwClient {
  url: string
  visibilityState?: string
  focused?: boolean
  postMessage?(message: unknown, transfer?: Transferable[]): void
  focus?(): Promise<unknown>
}

export interface SwPushManager {
  subscribe(options: unknown): Promise<unknown>
}

export interface SwRegistration {
  pushManager?: SwPushManager
  showNotification(title: string, options: SwNotificationOptions): Promise<void>
}

export interface SwScope {
  location: { origin: string }
  clients: {
    matchAll(options?: { type?: 'window' | 'all'; includeUncontrolled?: boolean }): Promise<SwClient[]>
    claim(): Promise<void>
    openWindow(url: string): Promise<SwClient | null>
  }
  registration: SwRegistration
  skipWaiting(): Promise<void>
  addEventListener(type: string, handler: (event: any) => void): void
}

export interface ExtendableEventLike {
  waitUntil(promise: Promise<unknown>): void
}

export interface PushEventLike extends ExtendableEventLike {
  data: { json(): unknown } | null
}

export interface NotificationClickEventLike extends ExtendableEventLike {
  notification: { close(): void; data?: unknown }
}

export interface PushSubscriptionChangeEventLike extends ExtendableEventLike {
  newSubscription?: unknown
  oldSubscription?: { options?: { applicationServerKey?: unknown } } | null
}

export interface PushHandlerOptions {
  visibilityTimeoutMs?: number
}

const VISIBILITY_TIMEOUT_MS = 1_000
const VISIBILITY_QUERY_TYPE = 'dsh:session-visibility-query'
const VISIBILITY_RESPONSE_TYPE = 'dsh:session-visibility'
const NOTIFICATION_OPEN_TYPE = 'dsh:session-notification'
const SUBSCRIPTION_CHANGED_TYPE = 'dsh:push-subscription-changed'

/** Parse one push payload and drop anything that cannot become a notification. */
export function parsePushPayload(raw: unknown): PushPayload | undefined {
  if (!isRecord(raw)) return undefined
  const title = typeof raw.title === 'string' ? raw.title : ''
  const body = typeof raw.body === 'string' ? raw.body : ''
  if (title === '' || body === '') return undefined
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : ''
  const tag = typeof raw.tag === 'string' && raw.tag !== ''
    ? raw.tag
    : sessionId === '' ? 'dsh-session' : `dsh-session-${sessionId}`
  return { sessionId, title, body, tag, test: raw.test === true }
}

export function parsePushEventData(data: { json(): unknown } | null | undefined): PushPayload | undefined {
  if (data === null || data === undefined) return undefined
  let raw: unknown
  try {
    raw = data.json()
  } catch {
    return undefined
  }
  return parsePushPayload(raw)
}

export function notificationOptionsFor(payload: PushPayload, origin: string): SwNotificationOptions {
  const icon = new URL('/icon-192.png', origin).href
  return {
    body: payload.body,
    tag: payload.tag,
    renotify: true,
    icon,
    badge: icon,
    data: { sessionId: payload.sessionId, test: payload.test },
  }
}

function sameOrigin(client: SwClient, origin: string): boolean {
  try {
    return new URL(client.url).origin === origin
  } catch {
    return false
  }
}

async function windowClients(scope: SwScope): Promise<SwClient[]> {
  try {
    const clients = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true })
    return Array.isArray(clients) ? clients : []
  } catch {
    return []
  }
}

/**
 * Ask visible and focused same-origin windows whether they are showing the session.
 * Suppresses only on an explicit visible:true answer within the timeout.
 */
export function querySessionVisibility(
  clients: readonly SwClient[],
  sessionId: string,
  options: { origin: string; timeoutMs?: number },
): Promise<boolean> {
  const targets = clients.filter(client => sameOrigin(client, options.origin)
    && client.visibilityState === 'visible'
    && client.focused === true
    && typeof client.postMessage === 'function')
  if (targets.length === 0 || sessionId === '') return Promise.resolve(false)
  const timeoutMs = options.timeoutMs ?? VISIBILITY_TIMEOUT_MS
  return new Promise((resolve) => {
    let settled = false
    let remaining = targets.length
    const channels: MessagePort[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (visible: boolean): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      for (const port of channels) {
        port.onmessage = null
        try {
          port.close()
        } catch {}
      }
      resolve(visible)
    }
    timer = setTimeout(() => { finish(false) }, timeoutMs)
    for (const client of targets) {
      let channel: MessageChannel
      try {
        channel = new MessageChannel()
      } catch {
        remaining -= 1
        continue
      }
      const port = channel.port1
      channels.push(port)
      let answered = false
      port.onmessage = (event: MessageEvent) => {
        if (settled || answered) return
        answered = true
        remaining -= 1
        const data: unknown = event.data
        if (isRecord(data) && data.type === VISIBILITY_RESPONSE_TYPE
          && data.sessionId === sessionId && data.visible === true) {
          finish(true)
          return
        }
        if (remaining <= 0) finish(false)
      }
      try {
        client.postMessage?.({ type: VISIBILITY_QUERY_TYPE, sessionId }, [channel.port2])
      } catch {
        answered = true
        remaining -= 1
        port.onmessage = null
        try {
          port.close()
        } catch {}
      }
    }
    if (remaining <= 0) finish(false)
  })
}

export function handlePushEvent(event: PushEventLike, scope: SwScope, options: PushHandlerOptions = {}): void {
  const payload = parsePushEventData(event.data)
  if (payload === undefined) {
    event.waitUntil(Promise.resolve())
    return
  }
  const task = (async () => {
    const clients = await windowClients(scope)
    const suppressed = await querySessionVisibility(clients, payload.sessionId, {
      origin: scope.location.origin,
      timeoutMs: options.visibilityTimeoutMs ?? VISIBILITY_TIMEOUT_MS,
    })
    if (suppressed) return
    await scope.registration.showNotification(payload.title, notificationOptionsFor(payload, scope.location.origin))
  })().catch(() => {})
  event.waitUntil(task)
}

export function handleNotificationClick(event: NotificationClickEventLike, scope: SwScope): void {
  try {
    event.notification.close()
  } catch {}
  const data: unknown = event.notification.data
  const sessionId = isRecord(data) && typeof data.sessionId === 'string' ? data.sessionId : ''
  const test = isRecord(data) && data.test === true
  const task = (async () => {
    const origin = scope.location.origin
    const clients = (await windowClients(scope)).filter(client => sameOrigin(client, origin))
    const target = clients.find(client => client.focused === true) ?? clients[0]
    if (target !== undefined) {
      try {
        await target.focus?.()
      } catch {}
      if (sessionId !== '' && !test) {
        try {
          target.postMessage?.({ type: NOTIFICATION_OPEN_TYPE, sessionId })
        } catch {}
      }
      return
    }
    const url = new URL('/', origin)
    if (sessionId !== '' && !test) url.hash = `session=${encodeURIComponent(sessionId)}`
    try {
      await scope.clients.openWindow(url.href)
    } catch {}
  })().catch(() => {})
  event.waitUntil(task)
}

export function handlePushSubscriptionChange(event: PushSubscriptionChangeEventLike, scope: SwScope): void {
  const task = (async () => {
    if (event.newSubscription === null || event.newSubscription === undefined) {
      const options = event.oldSubscription?.options
      const key = options?.applicationServerKey
      if (key !== null && key !== undefined) {
        const pushManager = scope.registration.pushManager
        if (pushManager !== undefined) {
          try {
            await pushManager.subscribe(options)
          } catch {}
        }
      }
    }
    const origin = scope.location.origin
    for (const client of await windowClients(scope)) {
      if (!sameOrigin(client, origin)) continue
      try {
        client.postMessage?.({ type: SUBSCRIPTION_CHANGED_TYPE })
      } catch {}
    }
  })().catch(() => {})
  event.waitUntil(task)
}

export function installServiceWorkerListeners(scope: SwScope, options: PushHandlerOptions = {}): void {
  scope.addEventListener('install', (event: ExtendableEventLike) => {
    event.waitUntil(scope.skipWaiting())
  })
  scope.addEventListener('activate', (event: ExtendableEventLike) => {
    event.waitUntil(scope.clients.claim())
  })
  scope.addEventListener('push', (event: PushEventLike) => {
    handlePushEvent(event, scope, options)
  })
  scope.addEventListener('notificationclick', (event: NotificationClickEventLike) => {
    handleNotificationClick(event, scope)
  })
  scope.addEventListener('pushsubscriptionchange', (event: PushSubscriptionChangeEventLike) => {
    handlePushSubscriptionChange(event, scope)
  })
}

/** Detect a real worker global by the capabilities the listeners rely on. */
export function isServiceWorkerScope(value: unknown): value is SwScope {
  if (!isRecord(value)) return false
  const { registration, clients, skipWaiting, addEventListener } = value
  return isRecord(registration) && typeof registration.showNotification === 'function'
    && isRecord(clients) && typeof clients.matchAll === 'function'
    && typeof skipWaiting === 'function'
    && typeof addEventListener === 'function'
}

const workerGlobal: unknown = globalThis
if (isServiceWorkerScope(workerGlobal)) {
  installServiceWorkerListeners(workerGlobal)
}
