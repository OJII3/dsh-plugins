/** Browser-side Web Push subscription lifecycle for the local Host. */

import {
  INFO_PATH,
  SUBSCRIBE_PATH,
  TEST_PATH,
  UNSUBSCRIBE_PATH,
  isRecord,
  type InfoResponse,
  type PushSubscriptionJson,
} from '../shared.ts'

export type PushPermission = NotificationPermission | 'unsupported'
export type PushState = 'unsupported' | 'inactive' | 'syncing' | 'active' | 'retrying' | 'error'

export interface PushSnapshot {
  supported: boolean
  permission: PushPermission
  preference: boolean
  enabled: boolean
  requesting: boolean
  state: PushState
  installHint: boolean
  subscriptions: number
  hub: boolean
  hosts: number
  error?: string
}

export interface LocaleAccess {
  getLocale(): { active: string }
  subscribe(listener: () => void): () => void
}

export interface ClientTarget {
  document: Document
  navigator: Navigator
  Notification?: typeof Notification
  localStorage?: Storage
  isSecureContext?: boolean
  PushManager?: typeof PushManager
  setTimeout: typeof setTimeout
  clearTimeout: typeof clearTimeout
  setInterval: typeof setInterval
  clearInterval: typeof clearInterval
  fetch: typeof fetch
  addEventListener: Window['addEventListener']
  removeEventListener: Window['removeEventListener']
}

export interface PushSyncOptions {
  target: ClientTarget
  locale: LocaleAccess
  warn?: (message: string, error?: unknown) => void
}

const PREFERENCE_KEY = 'dsh.pwa-push.enabled.v1'
const ROOT_SW_PATH = '/sw.js'
const ROOT_SW_SCOPE = '/'
const REFRESH_INTERVAL_MS = 30_000
const INFO_TIMEOUT_MS = 15_000
const SUBSCRIBE_TIMEOUT_MS = 20_000
const ACTIVE_TIMEOUT_MS = 8_000

interface SentSubscription {
  endpoint: string
  p256dh: string
  auth: string
  locale: string
}

function storageGet(storage: Storage | undefined, key: string): string | undefined {
  if (storage === undefined) return undefined
  try {
    const value = storage.getItem(key)
    return value === null || value === '' ? undefined : value
  } catch {
    return undefined
  }
}

function storageSet(storage: Storage | undefined, key: string, value: string): void {
  if (storage === undefined) return
  try {
    storage.setItem(key, value)
  } catch {
    // Storage refusal keeps the preference in memory for this page only.
  }
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) return undefined
  const padded = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=')
  try {
    const binary = atob(padded)
    const bytes = new Uint8Array(new ArrayBuffer(binary.length))
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch {
    return undefined
  }
}

function sameKey(subscription: PushSubscription, publicKey: string): boolean {
  const current = subscription.options?.applicationServerKey
  if (current === null || current === undefined) return false
  const expected = decodeBase64Url(publicKey)
  if (expected === undefined) return false
  const actual = new Uint8Array(current)
  if (actual.length !== expected.length) return false
  for (let index = 0; index < actual.length; index += 1) {
    if (actual[index] !== expected[index]) return false
  }
  return true
}

function serializeSubscription(subscription: PushSubscription): PushSubscriptionJson | undefined {
  let json: PushSubscriptionJSON
  try {
    json = subscription.toJSON()
  } catch {
    return undefined
  }
  const endpoint = json.endpoint ?? subscription.endpoint
  const keys = json.keys
  if (typeof endpoint !== 'string' || endpoint === '') return undefined
  if (keys === undefined || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return undefined
  const expirationTime = typeof json.expirationTime === 'number' ? json.expirationTime : subscription.expirationTime
  return {
    endpoint,
    expirationTime: expirationTime ?? null,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(message)) }, timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

function waitForActive(registration: ServiceWorkerRegistration, timeoutMs: number): Promise<void> {
  if (registration.active !== null && registration.active !== undefined) return Promise.resolve()
  const worker = registration.installing ?? registration.waiting
  if (worker === null || worker === undefined) return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      worker.removeEventListener('statechange', onChange)
      resolve()
    }
    const onChange = (): void => {
      if (worker.state === 'activated' || worker.state === 'redundant') finish()
    }
    const timer = setTimeout(finish, timeoutMs)
    worker.addEventListener('statechange', onChange)
    if (worker.state === 'activated' || worker.state === 'redundant') finish()
  })
}

function installHintOf(target: ClientTarget): boolean {
  const navigator = target.navigator
  const userAgent = navigator.userAgent
  const iOS = /iPad|iPhone|iPod/u.test(userAgent)
    || ((navigator as Navigator & { platform?: string }).platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (!iOS) return false
  if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return false
  return target.document.defaultView?.matchMedia?.('(display-mode: standalone)').matches !== true
}

/** Owns the local preference, PushManager subscription, and Host registration. */
export class PushSync {
  private readonly supported: boolean
  private readonly storage: Storage | undefined
  private readonly listeners = new Set<() => void>()
  private snapshot: PushSnapshot
  private running: Promise<void> | null = null
  private queued = false
  private started = false
  private disposed = false
  private releaseListeners: (() => void) | undefined
  private interval: ReturnType<typeof setInterval> | undefined
  private lastSent: SentSubscription | undefined

  constructor(private readonly options: PushSyncOptions) {
    const target = options.target
    this.supported = target.isSecureContext !== false
      && target.navigator.serviceWorker !== undefined
      && typeof target.PushManager === 'function'
      && target.Notification !== undefined
    try {
      this.storage = target.localStorage
    } catch {
      this.storage = undefined
    }
    const permission = this.currentPermission()
    const preference = this.readPreference()
    this.snapshot = {
      supported: this.supported,
      permission,
      preference,
      enabled: this.supported && preference && permission === 'granted',
      requesting: false,
      state: this.supported ? 'inactive' : 'unsupported',
      installHint: installHintOf(target),
      subscriptions: 0,
      hub: false,
      hosts: 0,
    }
  }

  readonly getSnapshot = (): PushSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(next: PushSnapshot): void {
    this.snapshot = next
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // A subscriber failure stays with the subscriber.
      }
    }
  }

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    if (!this.supported) return
    const target = this.options.target
    const onVisibility = (): void => {
      if (target.document.visibilityState === 'visible') void this.syncNow(false)
    }
    const onFocus = (): void => { void this.syncNow(false) }
    const onOnline = (): void => { void this.syncNow(false) }
    const container = target.navigator.serviceWorker
    const onMessage = (event: MessageEvent): void => {
      if (!isRecord(event.data) || event.data.type !== 'dsh:push-subscription-changed') return
      void this.syncNow(true)
    }
    const stopLocale = this.options.locale.subscribe(() => { void this.syncNow(false) })
    let stopPermission: (() => void) | undefined
    let permissionDisposed = false
    try {
      const permissions = target.navigator.permissions
      if (permissions !== undefined) {
        void permissions.query({ name: 'notifications' as PermissionName }).then((status) => {
          if (permissionDisposed) return
          const onChange = (): void => { void this.syncNow(false) }
          status.addEventListener('change', onChange)
          stopPermission = () => { status.removeEventListener('change', onChange) }
        }, () => {})
      }
    } catch {
      // Browsers without the Permissions API refresh on focus and visibility instead.
    }
    target.document.addEventListener('visibilitychange', onVisibility)
    target.addEventListener('focus', onFocus)
    target.addEventListener('online', onOnline)
    container?.addEventListener('message', onMessage)
    this.releaseListeners = () => {
      permissionDisposed = true
      target.document.removeEventListener('visibilitychange', onVisibility)
      target.removeEventListener('focus', onFocus)
      target.removeEventListener('online', onOnline)
      container?.removeEventListener('message', onMessage)
      stopLocale()
      stopPermission?.()
    }
    this.interval = target.setInterval(() => {
      if (target.document.visibilityState === 'visible') void this.syncNow(false)
    }, REFRESH_INTERVAL_MS)
    void this.cleanupLegacyRegistrations()
    void this.syncNow(true)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.releaseListeners?.()
    this.releaseListeners = undefined
    if (this.interval !== undefined) this.options.target.clearInterval(this.interval)
    this.interval = undefined
    this.listeners.clear()
  }

  syncNow(force = false): Promise<void> {
    if (!this.supported || this.disposed) return Promise.resolve()
    if (this.running !== null) {
      this.queued = true
      return this.running
    }
    const run = this.refresh(force).catch((error: unknown) => {
      this.options.warn?.('pwa-push: push subscription sync failed', error)
      this.publish({
        ...this.snapshot,
        state: this.snapshot.enabled ? 'retrying' : 'error',
        error: error instanceof Error ? error.message : String(error),
      })
    }).finally(() => {
      this.running = null
      if (this.queued && !this.disposed) {
        this.queued = false
        void this.syncNow(false)
      }
    })
    this.running = run
    return run
  }

  async setEnabled(next: boolean): Promise<void> {
    if (!this.supported) return
    if (!next) {
      this.writePreference(false)
      this.publish({ ...this.snapshot, preference: false, enabled: false })
      await this.syncNow(true)
      return
    }
    let permission = this.currentPermission()
    if (permission === 'default') {
      const ctor = this.options.target.Notification
      if (ctor === undefined) return
      this.publish({ ...this.snapshot, requesting: true })
      try {
        permission = await ctor.requestPermission()
      } catch {
        permission = this.currentPermission()
      }
      this.publish({ ...this.snapshot, requesting: false, permission })
    }
    if (permission !== 'granted') {
      this.writePreference(false)
      this.publish({ ...this.snapshot, preference: false, enabled: false })
      return
    }
    this.writePreference(true)
    this.publish({ ...this.snapshot, preference: true, enabled: true })
    await this.syncNow(true)
  }

  async testNow(): Promise<number> {
    const body = await this.postJson(TEST_PATH, {})
    return isRecord(body) && typeof body.sent === 'number' ? body.sent : 0
  }

  async getHostIds(): Promise<string[]> {
    try {
      return (await this.fetchInfo()).hosts.map(host => host.id)
    } catch {
      return []
    }
  }

  private async refresh(force: boolean): Promise<void> {
    const target = this.options.target
    const permission = this.currentPermission()
    const preference = this.readPreference()
    const enabled = permission === 'granted' && preference
    const refreshingState = force || this.snapshot.state !== 'active' ? 'syncing' : this.snapshot.state
    this.publish({ ...this.snapshot, permission, preference, enabled, state: refreshingState })
    const info = await this.fetchInfo()
    if (!info.enabled || info.publicKey === null) {
      this.publish({
        ...this.snapshot,
        permission,
        preference,
        enabled,
        state: 'error',
        subscriptions: info.subscriptions,
        hub: info.hub,
        hosts: info.hosts.length,
        error: 'Push is unavailable on this Host.',
      })
      return
    }
    const registration = await this.ensureRegistration()
    let existing = await registration.pushManager.getSubscription()
    if (!enabled) {
      if (existing !== null) {
        try {
          await this.postJson(UNSUBSCRIBE_PATH, { endpoint: existing.endpoint })
        } catch (error) {
          this.options.warn?.('pwa-push: Host subscription removal failed', error)
        }
        await existing.unsubscribe()
        this.lastSent = undefined
      }
      this.publish({
        ...this.snapshot,
        permission,
        preference,
        enabled: false,
        state: 'inactive',
        subscriptions: info.subscriptions,
        hub: info.hub,
        hosts: info.hosts.length,
      })
      return
    }
    const publicKey = info.publicKey
    if (existing !== null && !sameKey(existing, publicKey)) {
      try {
        await this.postJson(UNSUBSCRIBE_PATH, { endpoint: existing.endpoint })
      } catch (error) {
        this.options.warn?.('pwa-push: old subscription removal failed', error)
      }
      await existing.unsubscribe()
      existing = null
      this.lastSent = undefined
    }
    if (existing === null) {
      const key = decodeBase64Url(publicKey)
      if (key === undefined) throw new Error('Host VAPID public key is invalid')
      existing = await withTimeout(
        registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }),
        SUBSCRIBE_TIMEOUT_MS,
        'browser push subscription timed out',
      )
    }
    const subscription = serializeSubscription(existing)
    if (subscription === undefined) throw new Error('browser push subscription is incomplete')
    const locale = this.options.locale.getLocale().active
    const previous = this.lastSent
    const unchanged = previous !== undefined
      && previous.endpoint === subscription.endpoint
      && previous.p256dh === subscription.keys.p256dh
      && previous.auth === subscription.keys.auth
      && previous.locale === locale
    if (force || !unchanged || info.subscriptions === 0) {
      await this.postJson(SUBSCRIBE_PATH, { subscription, locale })
      this.lastSent = {
        endpoint: subscription.endpoint,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
        locale,
      }
    }
    this.publish({
      ...this.snapshot,
      permission,
      preference,
      enabled: true,
      state: 'active',
      subscriptions: Math.max(info.subscriptions, 1),
      hub: info.hub,
      hosts: info.hosts.length,
    })
  }

  private async ensureRegistration(): Promise<ServiceWorkerRegistration> {
    const container = this.options.target.navigator.serviceWorker
    if (container === undefined) throw new Error('Service Worker support is unavailable')
    let registration = await container.getRegistration(ROOT_SW_SCOPE)
    if (registration === undefined) {
      registration = await container.register(ROOT_SW_PATH, { scope: ROOT_SW_SCOPE })
    }
    await waitForActive(registration, ACTIVE_TIMEOUT_MS)
    return registration
  }

  private async cleanupLegacyRegistrations(): Promise<void> {
    const container = this.options.target.navigator.serviceWorker
    if (container === undefined || typeof container.getRegistrations !== 'function') return
    try {
      const registrations = await container.getRegistrations()
      for (const registration of registrations) {
        try {
          if (!new URL(registration.scope).pathname.startsWith('/api/pwa-push/host/')) continue
          const subscription = await registration.pushManager.getSubscription()
          if (subscription !== null) await subscription.unsubscribe()
          await registration.unregister()
        } catch {
          // A stale registration is best-effort cleanup only.
        }
      }
    } catch {
      // Browsers without registration enumeration keep their existing registrations.
    }
  }

  private async fetchInfo(): Promise<InfoResponse> {
    const response = await this.options.target.fetch(INFO_PATH, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(INFO_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`push info request failed (${response.status})`)
    const body: unknown = await response.json()
    if (!isRecord(body) || typeof body.enabled !== 'boolean' || typeof body.hub !== 'boolean'
      || typeof body.subscriptions !== 'number' || !Array.isArray(body.hosts)) {
      throw new Error('push info response is malformed')
    }
    const publicKey = typeof body.publicKey === 'string' && body.publicKey !== '' ? body.publicKey : null
    const hosts = body.hosts.filter((host): host is { id: string; name: string } =>
      isRecord(host) && typeof host.id === 'string' && typeof host.name === 'string')
    return {
      enabled: body.enabled,
      publicKey,
      ...(body.reason === 'unavailable' ? { reason: 'unavailable' as const } : {}),
      subscriptions: body.subscriptions,
      hub: body.hub,
      hosts,
    }
  }

  private async postJson(path: string, body: unknown): Promise<unknown> {
    const response = await this.options.target.fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(INFO_TIMEOUT_MS),
    })
    const parsed: unknown = await response.json().catch(() => undefined)
    if (!response.ok || (isRecord(parsed) && parsed.ok === false)) {
      const detail = isRecord(parsed) && typeof parsed.error === 'string' ? parsed.error : `HTTP ${response.status}`
      throw new Error(detail)
    }
    return parsed
  }

  private currentPermission(): PushPermission {
    return this.options.target.Notification?.permission ?? 'unsupported'
  }

  private readPreference(): boolean {
    return storageGet(this.storage, PREFERENCE_KEY) !== '0'
  }

  private writePreference(value: boolean): void {
    storageSet(this.storage, PREFERENCE_KEY, value ? '1' : '0')
  }
}
