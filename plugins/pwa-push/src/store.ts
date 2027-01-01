import { createHash } from 'node:crypto'
import { isRecord, type PushSubscriptionJson } from './shared.ts'
import type { VapidKeys } from './web-push.ts'

export interface CredentialsService {
  listRecords(): Promise<Array<{ key: string; kind: string }>>
  readRecord(key: string): Promise<{ kind: string; payload?: unknown } | undefined>
  modifyRecord(key: string, mutate: (current: unknown) => unknown): Promise<unknown>
  deleteRecord(key: string): Promise<void>
}

export interface Logger {
  warn(message: string): void
}

export interface SubscriptionRecord {
  endpoint: string
  expirationTime: number | null
  keys: { p256dh: string; auth: string }
  locale: string
  createdAt: number
  updatedAt: number
  vapid?: string
}

const SCOPE = 'pwa-push'
const SUBSCRIPTION_PREFIX = `${SCOPE}/sub-`
export const VAPID_KEY = `${SCOPE}/vapid`
const MAX_ENDPOINT_LENGTH = 2048
const LOCALE = /^[A-Za-z0-9-]{1,35}$/u
const BASE64URL = /^[A-Za-z0-9_-]+$/u

export class PushStoreError extends Error {
  readonly code: 'capacity' | 'invalid'
  constructor(message: string, code: 'capacity' | 'invalid') {
    super(message)
    this.name = 'PushStoreError'
    this.code = code
  }
}

export function isValidLocale(value: unknown): value is string {
  return typeof value === 'string' && LOCALE.test(value)
}

export function isValidPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string') return false
  if (endpoint.length === 0 || endpoint.length > MAX_ENDPOINT_LENGTH || /\s/u.test(endpoint)) return false
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.hostname.length === 0) return false
  if (url.username !== '' || url.password !== '') return false
  if (url.port !== '') return false
  const host = url.hostname.toLowerCase().replace(/\.$/u, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return false
  if (host.startsWith('[') && host.endsWith(']')) return false
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)) return false
  return !host.includes(':')
}

function decodeBase64Url(value: string): Buffer | undefined {
  if (!BASE64URL.test(value)) return undefined
  try {
    return Buffer.from(value, 'base64url')
  } catch {
    return undefined
  }
}

function validKeys(keys: unknown): keys is { p256dh: string; auth: string } {
  if (!isRecord(keys)) return false
  const { p256dh, auth } = keys
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return false
  const publicKey = decodeBase64Url(p256dh)
  const secret = decodeBase64Url(auth)
  return publicKey?.length === 65 && publicKey[0] === 0x04 && secret?.length === 16
}

export function normalizeSubscription(input: unknown): PushSubscriptionJson {
  if (!isRecord(input)) throw new PushStoreError('subscription must be an object', 'invalid')
  const { endpoint, expirationTime, keys } = input
  if (!isValidPushEndpoint(endpoint)) throw new PushStoreError('subscription endpoint is invalid', 'invalid')
  if (expirationTime !== null
    && (typeof expirationTime !== 'number' || !Number.isFinite(expirationTime) || expirationTime < 0)) {
    throw new PushStoreError('subscription expirationTime is invalid', 'invalid')
  }
  if (!validKeys(keys)) throw new PushStoreError('subscription keys are invalid', 'invalid')
  return { endpoint, expirationTime, keys: { p256dh: keys.p256dh, auth: keys.auth } }
}

function recordKey(endpoint: string): string {
  const digest = createHash('sha256').update(endpoint).digest('hex').slice(0, 32)
  return `${SUBSCRIPTION_PREFIX}${digest}`
}

function parseRecord(value: unknown): SubscriptionRecord | undefined {
  if (!isRecord(value) || value.kind !== 'grant' || !isRecord(value.payload)) return undefined
  const { endpoint, expirationTime, keys, locale, createdAt, updatedAt, vapid } = value.payload
  if (!isValidPushEndpoint(endpoint) || !isValidLocale(locale)) return undefined
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return undefined
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return undefined
  let normalized: PushSubscriptionJson
  try {
    normalized = normalizeSubscription({ endpoint, expirationTime, keys })
  } catch {
    return undefined
  }
  return {
    endpoint: normalized.endpoint,
    expirationTime: normalized.expirationTime,
    keys: normalized.keys,
    locale,
    createdAt,
    updatedAt,
    ...(validVapidPublicKey(vapid) ? { vapid } : {}),
  }
}

export class PushSubscriptionStore {
  constructor(
    private readonly credentials: CredentialsService,
    private readonly logger: Logger,
    private readonly maxSubscriptions: number,
  ) {}

  async load(): Promise<SubscriptionRecord[]> {
    const entries = await this.credentials.listRecords()
    const subscriptions: SubscriptionRecord[] = []
    for (const entry of entries) {
      if (!entry.key.startsWith(SUBSCRIPTION_PREFIX)) continue
      const record = parseRecord(await this.credentials.readRecord(entry.key))
      if (record === undefined) {
        this.logger.warn('pwa-push: dropped a malformed stored subscription record')
        continue
      }
      subscriptions.push(record)
    }
    return subscriptions
  }

  async get(endpoint: string): Promise<SubscriptionRecord | undefined> {
    if (!isValidPushEndpoint(endpoint)) return undefined
    return parseRecord(await this.credentials.readRecord(recordKey(endpoint)))
  }

  async upsert(subscription: PushSubscriptionJson, locale: string, now: number, vapid?: string): Promise<void> {
    if (!isValidLocale(locale)) throw new PushStoreError('locale is invalid', 'invalid')
    if (vapid !== undefined && !validVapidPublicKey(vapid)) {
      throw new PushStoreError('vapid key is invalid', 'invalid')
    }
    const normalized = normalizeSubscription(subscription)
    const existing = await this.get(normalized.endpoint)
    if (existing === undefined && (await this.load()).length >= this.maxSubscriptions) {
      throw new PushStoreError('subscription capacity is full', 'capacity')
    }
    const createdAt = existing?.createdAt ?? now
    await this.credentials.modifyRecord(recordKey(normalized.endpoint), () => ({
      kind: 'grant',
      payload: {
        endpoint: normalized.endpoint,
        expirationTime: normalized.expirationTime,
        keys: normalized.keys,
        locale,
        createdAt,
        updatedAt: now,
        ...(vapid === undefined ? {} : { vapid }),
      },
    }))
  }

  async remove(endpoint: string): Promise<void> {
    if (!isValidPushEndpoint(endpoint)) throw new PushStoreError('endpoint is invalid', 'invalid')
    await this.credentials.deleteRecord(recordKey(endpoint))
  }

  async prune(endpoints: readonly string[]): Promise<void> {
    for (const endpoint of endpoints) {
      if (isValidPushEndpoint(endpoint)) await this.credentials.deleteRecord(recordKey(endpoint))
    }
  }
}

function validVapidPublicKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const key = decodeBase64Url(value)
  return key?.length === 65 && key[0] === 0x04
}

function validVapidKeys(value: unknown): value is VapidKeys {
  if (!isRecord(value)) return false
  const { publicKey, privateKey } = value
  if (!validVapidPublicKey(publicKey) || typeof privateKey !== 'string') return false
  return decodeBase64Url(privateKey)?.length === 32
}

export class VapidKeyStore {
  private cached: VapidKeys | undefined
  private pending: Promise<VapidKeys> | undefined
  private generation = 0

  constructor(private readonly credentials: CredentialsService) {}

  loadOrCreate(generate: () => VapidKeys): Promise<VapidKeys> {
    if (this.cached !== undefined) return Promise.resolve(this.cached)
    if (this.pending === undefined) {
      const generation = this.generation
      this.pending = this.load(generate, generation).finally(() => {
        if (this.generation === generation) this.pending = undefined
      })
    }
    return this.pending
  }

  invalidate(): void {
    this.generation += 1
    this.cached = undefined
    this.pending = undefined
  }

  private async load(generate: () => VapidKeys, generation: number): Promise<VapidKeys> {
    let resolved: VapidKeys | undefined
    await this.credentials.modifyRecord(VAPID_KEY, (current) => {
      if (isRecord(current) && current.kind === 'grant' && isRecord(current.payload)
        && validVapidKeys(current.payload)) {
        resolved = {
          publicKey: current.payload.publicKey as string,
          privateKey: current.payload.privateKey as string,
        }
        return undefined
      }
      const generated = generate()
      resolved = generated
      return { kind: 'grant', payload: generated }
    })
    if (resolved === undefined) throw new Error('VAPID key generation did not produce a key pair')
    if (this.generation === generation) this.cached = resolved
    return resolved
  }
}
