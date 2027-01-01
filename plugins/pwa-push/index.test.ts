import { describe, expect, test } from 'bun:test'
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
} from 'node:crypto'
import { readFileSync } from 'node:fs'
import { notificationSessionCandidates } from './src/client/click.ts'
import { en, ja } from './src/client/locale.ts'
import { PushSync, testOutcomeFor, type ClientTarget } from './src/client/state.ts'
import { HubNotificationBridge } from './src/hub.ts'
import { NotificationService, buildPayload } from './src/notify.ts'
import { PushSubscriptionStore, VAPID_KEY, VapidKeyStore, normalizeSubscription } from './src/store.ts'
import { LocalNotificationTriggers } from './src/triggers.ts'
import { encryptPayload, generateVapidKeys, vapidJwt } from './src/web-push.ts'

const plugin = (await import('./lib/index.js')) as {
  apply: (ctx: any) => void
  inject: string[]
  name: string
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function makeSubscription(endpoint = 'https://push.example.test/send/abc') {
  const p256dh = Buffer.alloc(65)
  p256dh[0] = 0x04
  p256dh.fill(7, 1)
  const auth = Buffer.alloc(16)
  auth.fill(9)
  return {
    endpoint,
    expirationTime: null,
    keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') },
  }
}

function browserSubscription(publicKey: string, endpoint: string) {
  const subscription = {
    endpoint,
    expirationTime: null,
    options: { applicationServerKey: Uint8Array.from(Buffer.from(publicKey, 'base64url')) },
    unsubscribed: false,
    toJSON: () => ({
      endpoint,
      expirationTime: null,
      keys: makeSubscription(endpoint).keys,
    }),
    unsubscribe: async () => {
      subscription.unsubscribed = true
      return true
    },
  }
  return subscription
}

function clientTarget(options: {
  container: unknown
  fetch: (input: any, init?: RequestInit) => Promise<Response>
  preference?: string
  permission?: NotificationPermission
}): ClientTarget {
  const storage = new Map<string, string>()
  if (options.preference !== undefined) storage.set('dsh.pwa-push.enabled.v1', options.preference)
  const permission = options.permission ?? 'granted'
  return {
    document: {
      visibilityState: 'visible',
      defaultView: { matchMedia: () => ({ matches: true }) },
    },
    navigator: {
      serviceWorker: options.container,
      userAgent: 'test',
      platform: 'Linux',
      maxTouchPoints: 0,
    },
    Notification: { permission, requestPermission: async () => permission },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
    },
    isSecureContext: true,
    PushManager: function PushManager() {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: options.fetch,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as ClientTarget
}

function createCredentials() {
  const records = new Map<string, any>()
  return {
    records,
    async listRecords() {
      return [...records.entries()].map(([key, record]) => ({ key, kind: record.kind }))
    },
    async readRecord(key: string) {
      const record = records.get(key)
      return record === undefined ? undefined : JSON.parse(JSON.stringify(record))
    },
    async modifyRecord(key: string, mutate: (current: unknown) => unknown) {
      const current = records.get(key)
      const next = await mutate(current === undefined ? undefined : JSON.parse(JSON.stringify(current)))
      if (next !== undefined) records.set(key, JSON.parse(JSON.stringify(next)))
      return next
    },
    async deleteRecord(key: string) {
      records.delete(key)
    },
  }
}

function decodeJwtPart(part: string): any {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
}

describe('Web Push sender', () => {
  test('encrypts a payload that the browser can decrypt with its subscription keys', () => {
    const ua = createECDH('prime256v1')
    ua.generateKeys()
    const auth = randomBytes(16)
    const subscription = {
      endpoint: 'https://push.example.test/send/abc',
      expirationTime: null,
      keys: {
        p256dh: ua.getPublicKey().toString('base64url'),
        auth: auth.toString('base64url'),
      },
    }
    const body = encryptPayload('hello push', subscription)
    const salt = body.subarray(0, 16)
    const idLength = body[20] as number
    const applicationPublic = body.subarray(21, 21 + idLength)
    const encrypted = body.subarray(21 + idLength)
    const shared = ua.computeSecret(applicationPublic)
    const ikm = Buffer.from(hkdfSync('sha256', shared, auth, Buffer.concat([
      Buffer.from('WebPush: info\0'),
      ua.getPublicKey(),
      applicationPublic,
    ]), 32))
    const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16))
    const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
    const tag = encrypted.subarray(-16)
    const ciphertext = encrypted.subarray(0, -16)
    const decipher = createDecipheriv('aes-128-gcm', cek, nonce)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    expect(plain[plain.length - 1]).toBe(0x02)
    expect(plain.subarray(0, -1).toString('utf8')).toBe('hello push')
  })

  test('signs VAPID claims for the endpoint origin', () => {
    const keys = generateVapidKeys()
    const jwt = vapidJwt('https://push.example.test/send/abc', 'https://example.test', keys)
    const [headerPart, payloadPart, signaturePart] = jwt.split('.')
    expect(headerPart).toBeDefined()
    expect(payloadPart).toBeDefined()
    expect(signaturePart).toBeDefined()
    expect(decodeJwtPart(headerPart as string)).toEqual({ typ: 'JWT', alg: 'ES256' })
    const claims = decodeJwtPart(payloadPart as string)
    expect(claims.aud).toBe('https://push.example.test')
    expect(claims.sub).toBe('https://example.test')
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(86_400)
    const publicKey = Buffer.from(keys.publicKey, 'base64url')
    const key = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: publicKey.subarray(1, 33).toString('base64url'),
        y: publicKey.subarray(33, 65).toString('base64url'),
      },
    })
    const valid = verify(
      'sha256',
      Buffer.from(`${headerPart}.${payloadPart}`),
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signaturePart as string, 'base64url'),
    )
    expect(valid).toBe(true)
  })
})

describe('subscription validation and storage', () => {
  test('normalizes a valid browser subscription', () => {
    const subscription = makeSubscription()
    expect(normalizeSubscription(subscription)).toEqual(subscription)
  })

  test('rejects insecure or malformed endpoints and keys', () => {
    expect(() => normalizeSubscription({ ...makeSubscription(), endpoint: 'http://push.example.test/send' })).toThrow()
    expect(() => normalizeSubscription({ ...makeSubscription(), endpoint: 'https://localhost/send' })).toThrow()
    expect(() => normalizeSubscription({ ...makeSubscription(), endpoint: 'https://127.0.0.1/send' })).toThrow()
    expect(() => normalizeSubscription({ ...makeSubscription(), endpoint: 'https://push.example.test:8443/send' })).toThrow()
    expect(() => normalizeSubscription({ ...makeSubscription(), keys: { p256dh: 'bad', auth: 'bad' } })).toThrow()
  })

  test('upserts by endpoint and keeps creation time', async () => {
    const credentials = createCredentials()
    const store = new PushSubscriptionStore(credentials, { warn: () => {} }, 32)
    const subscription = makeSubscription()
    await store.upsert(subscription, 'ja', 100)
    await store.upsert(subscription, 'en', 200)
    const records = await store.load()
    expect(records).toHaveLength(1)
    expect(records[0]?.locale).toBe('en')
    expect(records[0]?.createdAt).toBe(100)
    expect(records[0]?.updatedAt).toBe(200)
    expect(records[0]?.vapid).toBeUndefined()
    await store.remove(subscription.endpoint)
    expect(await store.load()).toHaveLength(0)
  })

  test('persists the VAPID public key with the subscription', async () => {
    const credentials = createCredentials()
    const store = new PushSubscriptionStore(credentials, { warn: () => {} }, 32)
    const keys = generateVapidKeys()
    const subscription = makeSubscription()
    await store.upsert(subscription, 'en', 100, keys.publicKey)
    const records = await store.load()
    expect(records).toHaveLength(1)
    expect(records[0]?.vapid).toBe(keys.publicKey)
  })

  test('creates VAPID keys once and reuses them', async () => {
    const credentials = createCredentials()
    const vapid = new VapidKeyStore(credentials)
    const first = await vapid.loadOrCreate(generateVapidKeys)
    const second = await vapid.loadOrCreate(generateVapidKeys)
    expect(second).toEqual(first)
    expect(Buffer.from(first.publicKey, 'base64url')).toHaveLength(65)
    expect(Buffer.from(first.privateKey, 'base64url')).toHaveLength(32)
  })

  test('caches VAPID keys and reloads after invalidation', async () => {
    const credentials = createCredentials()
    let modifications = 0
    const modifyRecord = credentials.modifyRecord
    credentials.modifyRecord = async (key, mutate) => {
      if (key === VAPID_KEY) modifications += 1
      return modifyRecord(key, mutate)
    }
    const vapid = new VapidKeyStore(credentials)
    const first = await vapid.loadOrCreate(generateVapidKeys)
    await vapid.loadOrCreate(generateVapidKeys)
    expect(modifications).toBe(1)
    vapid.invalidate()
    const second = await vapid.loadOrCreate(generateVapidKeys)
    expect(modifications).toBe(2)
    expect(second).toEqual(first)
  })

  test('does not cache an in-flight VAPID load after invalidation', async () => {
    const credentials = createCredentials()
    let release: (() => void) | undefined
    let modifications = 0
    const modifyRecord = credentials.modifyRecord
    credentials.modifyRecord = async (key, mutate) => {
      if (key === VAPID_KEY) {
        modifications += 1
        if (modifications === 1) {
          await new Promise<void>((resolve) => { release = resolve })
        }
      }
      return modifyRecord(key, mutate)
    }
    const vapid = new VapidKeyStore(credentials)
    const pending = vapid.loadOrCreate(generateVapidKeys)
    for (let index = 0; index < 20 && release === undefined; index += 1) await sleep(2)
    expect(release).toBeDefined()
    vapid.invalidate()
    release?.()
    await pending
    await vapid.loadOrCreate(generateVapidKeys)
    expect(modifications).toBe(2)
  })
})

describe('notification payloads', () => {
  test('localizes turn and input bodies and truncates long titles', () => {
    const completed = buildPayload({
      sessionId: 'session-1',
      sessionTitle: 'My session',
      event: { kind: 'turn', failed: false },
    }, 'ja', 120)
    expect(completed).toBeDefined()
    expect(JSON.parse(completed as string)).toEqual({
      version: 1,
      sessionId: 'session-1',
      title: 'My session',
      body: 'ターンが完了しました',
      tag: 'dsh-session-session-1',
    })
    const approval = buildPayload({
      sessionId: 'session-1',
      sessionTitle: 'My session',
      event: { kind: 'input', interactionKind: 'approval' },
    }, 'en', 120)
    expect(JSON.parse(approval as string).body).toBe('Approval requested')
    const longTitle = buildPayload({
      sessionId: 'session-1',
      sessionTitle: 'あ'.repeat(1000),
      event: { kind: 'turn', failed: true },
    }, 'ja', 120)
    expect(longTitle).toBeDefined()
    expect(Buffer.byteLength(longTitle as string, 'utf8')).toBeLessThanOrEqual(3993)
    expect(JSON.parse(longTitle as string).body).toBe('ターンが失敗しました')
  })

  test('marks test payloads and leaves other events unmarked', () => {
    const test = buildPayload({
      sessionId: 'pwa-push-test',
      sessionTitle: 'DeepSeek Harness',
      event: { kind: 'test' },
    }, 'en', 120)
    expect(test).toBeDefined()
    expect(JSON.parse(test as string)).toEqual({
      version: 1,
      sessionId: 'pwa-push-test',
      title: 'DeepSeek Harness',
      body: 'Test notification',
      tag: 'dsh-session-pwa-push-test',
      test: true,
    })
    const turn = buildPayload({
      sessionId: 'session-1',
      sessionTitle: 'My session',
      event: { kind: 'turn', failed: false },
    }, 'en', 120)
    expect(JSON.parse(turn as string)).not.toHaveProperty('test')
  })

  test('prunes subscriptions that the push service reports as gone', async () => {
    const subscription = makeSubscription()
    const pruned: string[] = []
    const store = {
      load: async () => [{
        ...subscription,
        locale: 'en',
        createdAt: 1,
        updatedAt: 1,
      }],
      prune: async (endpoints: readonly string[]) => { pruned.push(...endpoints) },
    } as unknown as PushSubscriptionStore
    const service = new NotificationService({
      store,
      vapid: { loadOrCreate: async () => generateVapidKeys() } as unknown as VapidKeyStore,
      subject: 'https://example.test',
      ttlSeconds: 60,
      titleMaxBytes: 120,
      timeoutMs: 1000,
      logger: { warn: () => {} },
      send: async () => ({ ok: false, status: 410, error: 'gone' }),
    })
    const sent = await service.deliver({
      sessionId: 'session-1',
      sessionTitle: 'My session',
      event: { kind: 'turn', failed: false },
    })
    expect(sent).toBe(0)
    expect(pruned).toEqual([subscription.endpoint])
  })

  test('deliverDetailed reports sent and total counts', async () => {
    const first = makeSubscription('https://push.example.test/send/one')
    const second = makeSubscription('https://push.example.test/send/two')
    const pruned: string[] = []
    const store = {
      load: async () => [
        { ...first, locale: 'en', createdAt: 1, updatedAt: 1 },
        { ...second, locale: 'en', createdAt: 1, updatedAt: 1 },
      ],
      prune: async (endpoints: readonly string[]) => { pruned.push(...endpoints) },
    } as unknown as PushSubscriptionStore
    const service = new NotificationService({
      store,
      vapid: { loadOrCreate: async () => generateVapidKeys() } as unknown as VapidKeyStore,
      subject: 'https://example.test',
      ttlSeconds: 60,
      titleMaxBytes: 120,
      timeoutMs: 1000,
      logger: { warn: () => {} },
      send: async (subscription) => subscription.endpoint.endsWith('/one')
        ? { ok: true, status: 201 }
        : { ok: false, status: 410, error: 'gone' },
    })
    const report = await service.deliverDetailed({
      sessionId: 'session-1',
      sessionTitle: 'My session',
      event: { kind: 'turn', failed: false },
    })
    expect(report).toEqual({ sent: 1, total: 2 })
    expect(pruned).toEqual([second.endpoint])
  })

  test('deliverDetailed prunes and excludes subscriptions with a different VAPID key', async () => {
    const keys = generateVapidKeys()
    const other = generateVapidKeys()
    const stale = makeSubscription('https://push.example.test/send/stale')
    const current = makeSubscription('https://push.example.test/send/current')
    const legacy = makeSubscription('https://push.example.test/send/legacy')
    const pruned: string[] = []
    const sentTo: string[] = []
    const store = {
      load: async () => [
        { ...stale, locale: 'en', createdAt: 1, updatedAt: 1, vapid: other.publicKey },
        { ...current, locale: 'en', createdAt: 1, updatedAt: 1, vapid: keys.publicKey },
        { ...legacy, locale: 'en', createdAt: 1, updatedAt: 1 },
      ],
      prune: async (endpoints: readonly string[]) => { pruned.push(...endpoints) },
    } as unknown as PushSubscriptionStore
    const service = new NotificationService({
      store,
      vapid: { loadOrCreate: async () => keys } as unknown as VapidKeyStore,
      subject: 'https://example.test',
      ttlSeconds: 60,
      titleMaxBytes: 120,
      timeoutMs: 1000,
      logger: { warn: () => {} },
      send: async (subscription) => {
        sentTo.push(subscription.endpoint)
        return { ok: true, status: 201 }
      },
    })
    const report = await service.deliverDetailed({
      sessionId: 'session-1',
      sessionTitle: 'My session',
      event: { kind: 'turn', failed: false },
    })
    expect(report).toEqual({ sent: 2, total: 2 })
    expect(pruned).toEqual([stale.endpoint])
    expect(sentTo.sort()).toEqual([current.endpoint, legacy.endpoint].sort())
  })

  test('deliverDetailed prunes stale subscriptions even when no live ones remain', async () => {
    const keys = generateVapidKeys()
    const other = generateVapidKeys()
    const stale = makeSubscription('https://push.example.test/send/stale')
    const pruned: string[] = []
    const store = {
      load: async () => [{ ...stale, locale: 'en', createdAt: 1, updatedAt: 1, vapid: other.publicKey }],
      prune: async (endpoints: readonly string[]) => { pruned.push(...endpoints) },
    } as unknown as PushSubscriptionStore
    const service = new NotificationService({
      store,
      vapid: { loadOrCreate: async () => keys } as unknown as VapidKeyStore,
      subject: 'https://example.test',
      ttlSeconds: 60,
      titleMaxBytes: 120,
      timeoutMs: 1000,
      logger: { warn: () => {} },
      send: async () => ({ ok: true, status: 201 }),
    })
    const report = await service.deliverDetailed({
      sessionId: 'session-1',
      sessionTitle: 'My session',
      event: { kind: 'turn', failed: false },
    })
    expect(report).toEqual({ sent: 0, total: 0 })
    expect(pruned).toEqual([stale.endpoint])
  })

  test('deliverDetailed reports zero totals without subscriptions and throws on storage failure', async () => {
    const empty = new NotificationService({
      store: { load: async () => [], prune: async () => {} } as unknown as PushSubscriptionStore,
      vapid: { loadOrCreate: async () => generateVapidKeys() } as unknown as VapidKeyStore,
      subject: 'https://example.test',
      ttlSeconds: 60,
      titleMaxBytes: 120,
      timeoutMs: 1000,
      logger: { warn: () => {} },
      send: async () => ({ ok: true, status: 201 }),
    })
    const draft = { sessionId: 'session-1', sessionTitle: 'My session', event: { kind: 'turn' as const, failed: false } }
    expect(await empty.deliverDetailed(draft)).toEqual({ sent: 0, total: 0 })
    expect(await empty.sendTest()).toEqual({ sent: 0, total: 0 })
    const broken = new NotificationService({
      store: { load: async () => [], prune: async () => {} } as unknown as PushSubscriptionStore,
      vapid: { loadOrCreate: async () => { throw new Error('locked') } } as unknown as VapidKeyStore,
      subject: 'https://example.test',
      ttlSeconds: 60,
      titleMaxBytes: 120,
      timeoutMs: 1000,
      logger: { warn: () => {} },
      send: async () => ({ ok: true, status: 201 }),
    })
    await expect(broken.deliverDetailed(draft)).rejects.toThrow('locked')
    expect(await broken.deliver(draft)).toBe(0)
  })

  test('sendTest marks the payload as a test', async () => {
    let payload = ''
    const service = new NotificationService({
      store: {
        load: async () => [{ ...makeSubscription(), locale: 'en', createdAt: 1, updatedAt: 1 }],
        prune: async () => {},
      } as unknown as PushSubscriptionStore,
      vapid: { loadOrCreate: async () => generateVapidKeys() } as unknown as VapidKeyStore,
      subject: 'https://example.test',
      ttlSeconds: 60,
      titleMaxBytes: 120,
      timeoutMs: 1000,
      logger: { warn: () => {} },
      send: async (_subscription, body) => {
        payload = body
        return { ok: true, status: 201 }
      },
    })
    expect(await service.sendTest()).toEqual({ sent: 1, total: 1 })
    expect(JSON.parse(payload)).toMatchObject({ test: true, sessionId: 'pwa-push-test' })
  })
})

describe('local triggers', () => {
  test('notifies once when the main agent becomes idle after running', () => {
    const events: any[] = []
    const triggers = new LocalNotificationTriggers({
      notify: draft => { events.push(draft) },
      titleOf: () => 'Title',
      inputDelayMs: 5,
    })
    const session = { id: 'main', header: {} }
    triggers.onAgentStatus(session, 'running')
    triggers.onAgentStatus(session, 'idle')
    triggers.onAgentStatus(session, 'idle')
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ sessionId: 'main', sessionTitle: 'Title', event: { kind: 'turn', failed: false } })
    triggers.onAgentStatus(session, 'running')
    triggers.onTurnEnd(session, 'error')
    triggers.onAgentStatus(session, 'idle')
    expect(events).toHaveLength(2)
    expect(events[1].event).toEqual({ kind: 'turn', failed: true })
    triggers.dispose()
  })

  test('suppresses the idle notification for aborted, blocked, interrupted, and forked turns', () => {
    const events: any[] = []
    const triggers = new LocalNotificationTriggers({
      notify: draft => { events.push(draft) },
      titleOf: () => 'Title',
      inputDelayMs: 5,
    })
    const session = { id: 'main', header: {} }
    for (const reason of ['aborted', 'blocked', 'interrupted', 'forked']) {
      triggers.onAgentStatus(session, 'running')
      triggers.onTurnEnd(session, reason)
      triggers.onAgentStatus(session, 'idle')
    }
    expect(events).toHaveLength(0)
    triggers.onAgentStatus(session, 'running')
    triggers.onTurnEnd(session, 'completed')
    triggers.onAgentStatus(session, 'idle')
    expect(events).toHaveLength(1)
    expect(events[0].event).toEqual({ kind: 'turn', failed: false })
    triggers.dispose()
  })

  test('clears stale suppression when a new turn starts running', () => {
    const events: any[] = []
    const triggers = new LocalNotificationTriggers({
      notify: draft => { events.push(draft) },
      titleOf: () => 'Title',
      inputDelayMs: 5,
    })
    const session = { id: 'main', header: {} }
    triggers.onTurnEnd(session, 'aborted')
    triggers.onAgentStatus(session, 'running')
    triggers.onAgentStatus(session, 'idle')
    expect(events).toHaveLength(1)
    expect(events[0].event).toEqual({ kind: 'turn', failed: false })
    triggers.onAgentStatus(session, 'running')
    triggers.onTurnEnd(session, 'aborted')
    triggers.onAgentStatus(session, 'idle')
    expect(events).toHaveLength(1)
    triggers.dispose()
  })

  test('ignores subagent turn-end events', () => {
    const events: any[] = []
    const triggers = new LocalNotificationTriggers({
      notify: draft => { events.push(draft) },
      titleOf: () => 'Title',
      inputDelayMs: 5,
    })
    const subagent = { id: 'sub', header: { origin: 'subagent' } }
    triggers.onAgentStatus(subagent, 'running')
    triggers.onTurnEnd(subagent, 'error')
    triggers.onAgentStatus(subagent, 'idle')
    expect(events).toHaveLength(0)
    triggers.dispose()
  })

  test('excludes subagents from both turn and input notifications', async () => {
    const events: any[] = []
    const triggers = new LocalNotificationTriggers({
      notify: draft => { events.push(draft) },
      titleOf: () => 'Title',
      inputDelayMs: 5,
    })
    const subagent = { id: 'sub', header: { origin: 'subagent' } }
    triggers.onAgentStatus(subagent, 'running')
    triggers.onAgentStatus(subagent, 'idle')
    triggers.onTurnEnd(subagent, 'error')
    await triggers.observeInput(subagent, 'approval', async () => { await sleep(20); return 'ok' })
    expect(events).toHaveLength(0)
    triggers.dispose()
  })

  test('waits for pending input and cancels when it is answered first', async () => {
    const events: any[] = []
    const triggers = new LocalNotificationTriggers({
      notify: draft => { events.push(draft) },
      titleOf: () => 'Title',
      inputDelayMs: 15,
    })
    const session = { id: 'main', header: {} }
    const pending = triggers.observeInput(session, 'approval', async () => {
      await sleep(40)
      return 'answered'
    })
    await sleep(30)
    expect(events).toHaveLength(1)
    expect(events[0].event).toEqual({ kind: 'input', interactionKind: 'approval' })
    await pending
    await triggers.observeInput(session, 'question', async () => 'quick')
    await sleep(30)
    expect(events).toHaveLength(1)
    triggers.dispose()
  })
})

describe('hub notifications', () => {
  test('observes remote completions and pending inputs without answering', async () => {
    const events: any[] = []
    const streamHandlers = new Map<string, (value?: unknown) => void>()
    let canceled = false
    const stream = {
      on(event: string, handler: (value?: unknown) => void) { streamHandlers.set(event, handler) },
      cancel() { canceled = true },
    }
    const push = (value: unknown) => { streamHandlers.get('item')?.(value) }
    let completionListener: ((completion: any) => void) | undefined
    let openEventsCalls = 0
    const hub = {
      hosts: () => [{ id: 'host-a', name: 'A' }],
      refreshHosts: async () => {},
      onInvalidate: () => () => {},
      onSessionCompleted: (listener: (completion: any) => void) => {
        completionListener = listener
        return () => { completionListener = undefined }
      },
      remote: () => ({
        listSessions: async () => [
          {
            sessionId: 's1',
            blank: false,
            cwd: '/tmp/project',
            projections: { values: { title: 'Remote session' } },
          },
          { sessionId: 'sub', blank: false, origin: 'subagent' },
        ],
        openEvents: async () => {
          openEventsCalls += 1
          return stream
        },
      }),
    }
    const bridge = new HubNotificationBridge({
      hub,
      notify: draft => { events.push(draft) },
      logger: { warn: () => {} },
      inputDelayMs: 10,
    })
    bridge.start()
    for (let index = 0; index < 20 && openEventsCalls === 0; index += 1) await sleep(5)
    expect(openEventsCalls).toBe(1)

    push({ type: 'waterfall', event: 'approval/request', eventId: 'e1', agentId: 's1', request: {} })
    await sleep(30)
    expect(events.at(-1)).toMatchObject({
      sessionId: 'mhh:host-a:s1',
      sessionTitle: 'Remote session',
      event: { kind: 'input', interactionKind: 'approval' },
    })
    const afterInput = events.length

    push({ type: 'waterfall', event: 'user-questions/request', eventId: 'e2', agentId: 'sub', request: {} })
    await sleep(30)
    expect(events.length).toBe(afterInput)

    push({ type: 'waterfall', event: 'user-questions/request', eventId: 'e3', agentId: 's1', request: {} })
    push({ type: 'cancel', eventId: 'e3' })
    await sleep(30)
    expect(events.length).toBe(afterInput)

    completionListener?.({ hostId: 'host-a', sessionId: 's1', completedTurn: 2, failed: true })
    await sleep(20)
    expect(events.at(-1)).toMatchObject({
      sessionId: 'mhh:host-a:s1',
      event: { kind: 'turn', failed: true },
    })
    bridge.stop()
    expect(canceled).toBe(true)
  })

  test('logs a stream error detail once per host', async () => {
    const warnings: string[] = []
    const streamHandlers = new Map<string, (value?: unknown) => void>()
    let openEventsCalls = 0
    const stream = {
      on(event: string, handler: (value?: unknown) => void) { streamHandlers.set(event, handler) },
      cancel() {},
    }
    const hub = {
      hosts: () => [{ id: 'host-a', name: 'A' }],
      refreshHosts: async () => {},
      onInvalidate: () => () => {},
      onSessionCompleted: () => () => {},
      remote: () => ({
        listSessions: async () => [],
        openEvents: async () => {
          openEventsCalls += 1
          return stream
        },
      }),
    }
    const bridge = new HubNotificationBridge({
      hub,
      notify: () => {},
      logger: { warn: message => { warnings.push(message) } },
      inputDelayMs: 10,
    })
    bridge.start()
    for (let index = 0; index < 20 && openEventsCalls === 0; index += 1) await sleep(5)
    expect(openEventsCalls).toBe(1)
    const error = Object.assign(new Error('remote host is offline'), { name: 'HostError' })
    streamHandlers.get('error')?.(error)
    streamHandlers.get('error')?.(error)
    await sleep(10)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('HostError: remote host is offline')
    bridge.stop()
  })
})

describe('Host routes', () => {
  test('exposes owner-only info, subscribe, and unsubscribe routes', async () => {
    const credentials = createCredentials()
    let vapidLoads = 0
    const modifyRecord = credentials.modifyRecord
    credentials.modifyRecord = async (key, mutate) => {
      if (key === VAPID_KEY) vapidLoads += 1
      return modifyRecord(key, mutate)
    }
    const routes = new Map<string, any>()
    const listeners = new Map<string, Set<(...args: any[]) => any>>()
    const hub = { hosts: () => [{ id: 'host-a', name: 'A' }] }
    const ctx = {
      credentials,
      logger: { warn: () => {} },
      connection: {
        fetch: {
          register(route: any) {
            routes.set(route.path, route)
            return async () => {}
          },
        },
      },
      effect(fn: () => unknown) {
        const disposer = fn()
        return () => {
          if (typeof disposer === 'function') disposer()
        }
      },
      on(event: string, handler: (...args: any[]) => any) {
        if (!listeners.has(event)) listeners.set(event, new Set())
        listeners.get(event)?.add(handler)
        return () => {}
      },
      get(name: string) {
        return name === 'multiHostHub' ? hub : undefined
      },
      inject() {},
    }
    expect(plugin.name).toBe('pwa-push')
    expect(plugin.inject).toEqual(['connection', 'credentials'])
    plugin.apply(ctx)
    expect(routes.has('/api/pwa-push/info')).toBe(true)
    expect(routes.has('/api/pwa-push/subscribe')).toBe(true)
    expect(routes.has('/api/pwa-push/unsubscribe')).toBe(true)
    expect(routes.has('/api/pwa-push/sw.js')).toBe(true)
    expect(routes.has('/api/pwa-push/test')).toBe(true)

    const serviceWorkerResponse = await routes.get('/api/pwa-push/sw.js').fetch(
      new Request('https://hub.example.test/api/pwa-push/sw.js'),
    )
    expect(serviceWorkerResponse.status).toBe(200)
    expect(serviceWorkerResponse.headers.get('content-type')).toBe('application/javascript; charset=utf-8')
    expect(serviceWorkerResponse.headers.get('cache-control')).toBe('no-store')
    const serviceWorkerBody = await serviceWorkerResponse.text()
    expect(serviceWorkerBody).toContain('notificationclick')
    expect(serviceWorkerBody).toContain('pushsubscriptionchange')
    expect(serviceWorkerBody).toMatch(/addEventListener\(["']push["']/)

    const infoResponse = await routes.get('/api/pwa-push/info').fetch(
      new Request('https://hub.example.test/api/pwa-push/info'),
    )
    const info = await infoResponse.json() as any
    expect(info.enabled).toBe(true)
    expect(typeof info.publicKey).toBe('string')
    expect(Buffer.from(info.publicKey, 'base64url')).toHaveLength(65)
    expect(info.hub).toBe(true)
    expect(info.hosts).toEqual([{ id: 'host-a', name: 'A' }])

    const subscription = makeSubscription()
    const subscribeResponse = await routes.get('/api/pwa-push/subscribe').fetch(
      new Request('https://hub.example.test/api/pwa-push/subscribe', {
        method: 'POST',
        body: JSON.stringify({ subscription, locale: 'ja' }),
      }),
    )
    expect(subscribeResponse.status).toBe(200)
    const afterSubscribe = await (await routes.get('/api/pwa-push/info').fetch(
      new Request('https://hub.example.test/api/pwa-push/info'),
    )).json() as any
    expect(afterSubscribe.subscriptions).toBe(1)

    const unsubscribeResponse = await routes.get('/api/pwa-push/unsubscribe').fetch(
      new Request('https://hub.example.test/api/pwa-push/unsubscribe', {
        method: 'POST',
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      }),
    )
    expect(unsubscribeResponse.status).toBe(200)
    const afterUnsubscribe = await (await routes.get('/api/pwa-push/info').fetch(
      new Request('https://hub.example.test/api/pwa-push/info'),
    )).json() as any
    expect(afterUnsubscribe.subscriptions).toBe(0)

    const testResponse = await routes.get('/api/pwa-push/test').fetch(
      new Request('https://hub.example.test/api/pwa-push/test', { method: 'POST', body: '{}' }),
    )
    expect(testResponse.status).toBe(200)
    expect(await testResponse.json()).toEqual({ ok: true, sent: 0, total: 0 })

    expect(vapidLoads).toBe(1)
    for (const handler of listeners.get('credentials/record-updated') ?? []) handler(VAPID_KEY)
    const reloaded = await (await routes.get('/api/pwa-push/info').fetch(
      new Request('https://hub.example.test/api/pwa-push/info'),
    )).json() as any
    expect(reloaded.enabled).toBe(true)
    expect(vapidLoads).toBe(2)
    for (const handler of listeners.get('credentials/record-updated') ?? []) handler('pwa-push/sub-unrelated')
    await routes.get('/api/pwa-push/info').fetch(
      new Request('https://hub.example.test/api/pwa-push/info'),
    )
    expect(vapidLoads).toBe(2)
  })
})

describe('browser helpers and settings', () => {
  test('prefers the local id and falls back to virtual host ids', () => {
    expect(notificationSessionCandidates('session-1', ['host-a', 'host-b'])).toEqual([
      'session-1',
      'mhh:host-a:session-1',
      'mhh:host-b:session-1',
    ])
    expect(notificationSessionCandidates('mhh:host-a:session-1', ['host-a'])).toEqual([
      'mhh:host-a:session-1',
    ])
  })

  test('keeps the locale dictionaries in sync', () => {
    expect(Object.keys(ja).sort()).toEqual(Object.keys(en).sort())
  })

  test('treats an older host response with sent but zero total as sent', () => {
    expect(testOutcomeFor({ sent: 1, total: 0 })).toBe('sent')
    expect(testOutcomeFor({ sent: 0, total: 0 })).toBe('none')
    expect(testOutcomeFor({ sent: 1, total: 2 })).toBe('partial')
    expect(testOutcomeFor({ sent: 2, total: 2 })).toBe('sent')
    expect(testOutcomeFor({ sent: 0, total: 2 })).toBe('failed')
  })

  test('subscribes, syncs, and unsubscribes through the Host routes', async () => {
    const publicKey = Buffer.from([
      0x04,
      ...new Uint8Array(64).fill(5),
    ]).toString('base64url')
    const calls: Array<{ path: string; body?: any }> = []
    let unsubscribed = false
    const subscription = {
      endpoint: 'https://push.example.test/send/abc',
      expirationTime: null,
      options: { applicationServerKey: Uint8Array.from(Buffer.from(publicKey, 'base64url')) },
      toJSON: () => ({
        endpoint: 'https://push.example.test/send/abc',
        expirationTime: null,
        keys: makeSubscription().keys,
      }),
      unsubscribe: async () => {
        unsubscribed = true
        return true
      },
    }
    let current: typeof subscription | null = null
    let updates = 0
    const registration = {
      scope: 'https://dsh.example.test/api/pwa-push/',
      active: {},
      update: async () => { updates += 1 },
      pushManager: {
        getSubscription: async () => current,
        subscribe: async () => {
          current = subscription
          return subscription
        },
      },
    }
    const registered: Array<{ script: string; scope?: string }> = []
    const lookedUp: string[] = []
    let registeredRegistration: typeof registration | undefined
    const container = {
      getRegistration: async (url: string) => {
        lookedUp.push(url)
        return registeredRegistration
      },
      register: async (script: string, options?: { scope?: string }) => {
        registered.push({ script, scope: options?.scope })
        registeredRegistration = registration
        return registration
      },
      getRegistrations: async () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    const storage = new Map<string, string>()
    storage.set('dsh.pwa-push.enabled.v1', '1')
    const localStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
    }
    const fetch = async (input: any, init?: RequestInit) => {
      const path = String(input)
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      calls.push({ path, body })
      if (path === '/api/pwa-push/info') {
        return new Response(JSON.stringify({
          enabled: true,
          publicKey,
          subscriptions: 0,
          hub: true,
          hosts: [{ id: 'host-a', name: 'A' }],
        }))
      }
      if (path === '/api/pwa-push/test') {
        return new Response(JSON.stringify({ ok: true, sent: 1, total: 2 }))
      }
      return new Response(JSON.stringify({ ok: true }))
    }
    const target = {
      document: {
        visibilityState: 'visible',
        defaultView: { matchMedia: () => ({ matches: true }) },
      },
      navigator: {
        serviceWorker: container,
        userAgent: 'test',
        platform: 'Linux',
        maxTouchPoints: 0,
      },
      Notification: { permission: 'granted', requestPermission: async () => 'granted' },
      localStorage,
      isSecureContext: true,
      PushManager: function PushManager() {},
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      fetch,
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as ClientTarget
    const controller = new PushSync({
      target,
      locale: { getLocale: () => ({ active: 'ja' }), subscribe: () => () => {} },
      warn: () => {},
    })
    await controller.syncNow(true)
    expect(controller.getSnapshot().state).toBe('active')
    expect(controller.getSnapshot().subscriptions).toBe(1)
    expect(controller.getSnapshot().hub).toBe(true)
    expect(controller.getSnapshot().hosts).toBe(1)
    expect(calls.some(call => call.path === '/api/pwa-push/subscribe' && call.body?.locale === 'ja')).toBe(true)
    expect(registered).toEqual([{ script: '/api/pwa-push/sw.js', scope: '/api/pwa-push/' }])
    expect(registered.some(call => call.script === '/sw.js')).toBe(false)
    expect(updates).toBe(0)
    const { setEnabled, testNow } = controller
    expect(await testNow()).toEqual({ sent: 1, total: 2 })

    await setEnabled(false)
    expect(controller.getSnapshot().state).toBe('inactive')
    expect(unsubscribed).toBe(true)
    expect(calls.some(call => call.path === '/api/pwa-push/unsubscribe')).toBe(true)
    expect(lookedUp).toEqual(['/api/pwa-push/', '/api/pwa-push/'])
    controller.dispose()
  })

  test('turns notifications on from a detached switch callback', async () => {
    const publicKey = Buffer.from([0x04, ...new Uint8Array(64).fill(5)]).toString('base64url')
    const subscription = browserSubscription(publicKey, 'https://push.example.test/send/on')
    const registration = {
      scope: 'https://dsh.example.test/api/pwa-push/',
      active: {},
      update: async () => {},
      pushManager: {
        getSubscription: async () => null,
        subscribe: async () => subscription,
      },
    }
    const container = {
      getRegistration: async () => registration,
      register: async () => registration,
      getRegistrations: async () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    const calls: Array<{ path: string; body?: any }> = []
    const controller = new PushSync({
      target: clientTarget({
        container,
        preference: '0',
        permission: 'granted',
        fetch: async (input: any, init?: RequestInit) => {
          const path = String(input)
          calls.push({ path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
          if (path === '/api/pwa-push/info') {
            return new Response(JSON.stringify({ enabled: true, publicKey, subscriptions: 0, hub: false, hosts: [] }))
          }
          return new Response(JSON.stringify({ ok: true }))
        },
      }),
      locale: { getLocale: () => ({ active: 'ja' }), subscribe: () => () => {} },
      warn: () => {},
    })
    await controller.syncNow(true)
    expect(controller.getSnapshot().preference).toBe(false)
    expect(controller.getSnapshot().state).toBe('inactive')
    const { setEnabled } = controller
    await setEnabled(true)
    expect(controller.getSnapshot().preference).toBe(true)
    expect(controller.getSnapshot().permission).toBe('granted')
    expect(controller.getSnapshot().enabled).toBe(true)
    expect(controller.getSnapshot().state).toBe('active')
    expect(calls.some(call => call.path === '/api/pwa-push/subscribe' && call.body?.locale === 'ja')).toBe(true)
    controller.dispose()
  })

  test('reuses an existing plugin registration and updates it once per session', async () => {
    const publicKey = Buffer.from([0x04, ...new Uint8Array(64).fill(5)]).toString('base64url')
    const subscription = browserSubscription(publicKey, 'https://push.example.test/send/plugin')
    let updates = 0
    const registration = {
      scope: 'https://dsh.example.test/api/pwa-push/',
      active: {},
      update: () => {
        updates += 1
        return Promise.reject(new Error('offline'))
      },
      pushManager: { getSubscription: async () => subscription, subscribe: async () => subscription },
    }
    const registered: string[] = []
    const lookedUp: string[] = []
    const container = {
      getRegistration: async (url: string) => {
        lookedUp.push(url)
        return registration
      },
      register: async (script: string) => {
        registered.push(script)
        return registration
      },
      getRegistrations: async () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    const controller = new PushSync({
      target: clientTarget({
        container,
        preference: '1',
        fetch: async (input: any) => {
          if (String(input) === '/api/pwa-push/info') {
            return new Response(JSON.stringify({ enabled: true, publicKey, subscriptions: 0, hub: false, hosts: [] }))
          }
          return new Response(JSON.stringify({ ok: true }))
        },
      }),
      locale: { getLocale: () => ({ active: 'en' }), subscribe: () => () => {} },
      warn: () => {},
    })
    await controller.syncNow(true)
    await controller.syncNow(true)
    expect(controller.getSnapshot().state).toBe('active')
    expect(registered).toEqual([])
    expect(updates).toBe(1)
    expect(lookedUp).toEqual(['/api/pwa-push/', '/api/pwa-push/'])
    controller.dispose()
  })

  test('stays inactive without a stored preference and ignores the root registration', async () => {
    const publicKey = Buffer.from([0x04, ...new Uint8Array(64).fill(5)]).toString('base64url')
    const rootSubscription = browserSubscription(publicKey, 'https://push.example.test/send/root')
    const rootRegistration = {
      scope: 'https://dsh.example.test/',
      pushManager: { getSubscription: async () => rootSubscription },
      unregister: async () => true,
    }
    const registered: string[] = []
    const lookedUp: string[] = []
    const container = {
      getRegistration: async (url: string) => {
        lookedUp.push(url)
        return rootRegistration
      },
      register: async (script: string) => {
        registered.push(script)
        return rootRegistration
      },
      getRegistrations: async () => [rootRegistration],
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    const controller = new PushSync({
      target: clientTarget({
        container,
        fetch: async () => { throw new Error('offline') },
      }),
      locale: { getLocale: () => ({ active: 'en' }), subscribe: () => () => {} },
      warn: () => {},
    })
    await controller.syncNow(true)
    const snapshot = controller.getSnapshot()
    expect(snapshot.preference).toBe(false)
    expect(snapshot.enabled).toBe(false)
    expect(snapshot.state).toBe('inactive')
    expect(registered).toEqual([])
    expect(lookedUp).toEqual(['/api/pwa-push/'])
    expect(rootSubscription.unsubscribed).toBe(false)
    controller.dispose()
  })

  test('migrates legacy registrations and the root subscription for the matching key once', async () => {
    const publicKey = Buffer.from([0x04, ...new Uint8Array(64).fill(5)]).toString('base64url')
    const rootSubscription = browserSubscription(publicKey, 'https://push.example.test/send/root')
    const legacySubscription = browserSubscription(publicKey, 'https://push.example.test/send/legacy')
    let rootUnregistered = false
    let legacyUnregistered = false
    const rootRegistration = {
      scope: 'https://dsh.example.test/',
      pushManager: { getSubscription: async () => rootSubscription },
      unregister: async () => { rootUnregistered = true; return true },
    }
    const legacyRegistration = {
      scope: 'https://dsh.example.test/api/pwa-push/host/',
      pushManager: { getSubscription: async () => legacySubscription },
      unregister: async () => { legacyUnregistered = true; return true },
    }
    const pluginSubscription = browserSubscription(publicKey, 'https://push.example.test/send/plugin')
    const pluginRegistration = {
      scope: 'https://dsh.example.test/api/pwa-push/',
      active: {},
      pushManager: { getSubscription: async () => null, subscribe: async () => pluginSubscription },
    }
    const calls: Array<{ path: string; body?: any }> = []
    let registrationListCalls = 0
    const container = {
      getRegistration: async () => pluginRegistration,
      register: async () => pluginRegistration,
      getRegistrations: async () => {
        registrationListCalls += 1
        return [rootRegistration, legacyRegistration]
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    const controller = new PushSync({
      target: clientTarget({
        container,
        preference: '1',
        fetch: async (input: any, init?: RequestInit) => {
          const path = String(input)
          calls.push({ path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
          if (path === '/api/pwa-push/info') {
            return new Response(JSON.stringify({ enabled: true, publicKey, subscriptions: 0, hub: false, hosts: [] }))
          }
          return new Response(JSON.stringify({ ok: true }))
        },
      }),
      locale: { getLocale: () => ({ active: 'en' }), subscribe: () => () => {} },
      warn: () => {},
    })
    await controller.syncNow(true)
    expect(controller.getSnapshot().state).toBe('active')
    expect(rootSubscription.unsubscribed).toBe(true)
    expect(rootUnregistered).toBe(false)
    expect(legacySubscription.unsubscribed).toBe(true)
    expect(legacyUnregistered).toBe(true)
    const unsubscribed = calls
      .filter(call => call.path === '/api/pwa-push/unsubscribe')
      .map(call => call.body?.endpoint)
    expect(unsubscribed.sort()).toEqual([rootSubscription.endpoint, legacySubscription.endpoint].sort())
    expect(registrationListCalls).toBe(1)
    await controller.syncNow(true)
    expect(registrationListCalls).toBe(1)
    controller.dispose()
  })

  test('leaves a root subscription with a different VAPID key untouched', async () => {
    const publicKey = Buffer.from([0x04, ...new Uint8Array(64).fill(5)]).toString('base64url')
    const otherKey = Buffer.from([0x04, ...new Uint8Array(64).fill(6)]).toString('base64url')
    const rootSubscription = browserSubscription(otherKey, 'https://push.example.test/send/root')
    const rootRegistration = {
      scope: 'https://dsh.example.test/',
      pushManager: { getSubscription: async () => rootSubscription },
      unregister: async () => true,
    }
    const pluginSubscription = browserSubscription(publicKey, 'https://push.example.test/send/plugin')
    const pluginRegistration = {
      scope: 'https://dsh.example.test/api/pwa-push/',
      active: {},
      pushManager: { getSubscription: async () => null, subscribe: async () => pluginSubscription },
    }
    const calls: Array<{ path: string }> = []
    const container = {
      getRegistration: async () => pluginRegistration,
      register: async () => pluginRegistration,
      getRegistrations: async () => [rootRegistration],
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    const controller = new PushSync({
      target: clientTarget({
        container,
        preference: '1',
        fetch: async (input: any) => {
          const path = String(input)
          calls.push({ path })
          if (path === '/api/pwa-push/info') {
            return new Response(JSON.stringify({ enabled: true, publicKey, subscriptions: 0, hub: false, hosts: [] }))
          }
          return new Response(JSON.stringify({ ok: true }))
        },
      }),
      locale: { getLocale: () => ({ active: 'en' }), subscribe: () => () => {} },
      warn: () => {},
    })
    await controller.syncNow(true)
    expect(controller.getSnapshot().state).toBe('active')
    expect(rootSubscription.unsubscribed).toBe(false)
    expect(calls.some(call => call.path === '/api/pwa-push/unsubscribe')).toBe(false)
    controller.dispose()
  })

  test('disables and removes the subscription even when the Host is unreachable', async () => {
    const publicKey = Buffer.from([0x04, ...new Uint8Array(64).fill(5)]).toString('base64url')
    const subscription = browserSubscription(publicKey, 'https://push.example.test/send/plugin')
    const registration = {
      scope: 'https://dsh.example.test/api/pwa-push/',
      active: {},
      pushManager: { getSubscription: async () => subscription, subscribe: async () => subscription },
    }
    const attempted: string[] = []
    const registered: string[] = []
    const container = {
      getRegistration: async () => registration,
      register: async (script: string) => {
        registered.push(script)
        return registration
      },
      getRegistrations: async () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    const controller = new PushSync({
      target: clientTarget({
        container,
        preference: '1',
        fetch: async (input: any) => {
          attempted.push(String(input))
          throw new Error('offline')
        },
      }),
      locale: { getLocale: () => ({ active: 'en' }), subscribe: () => () => {} },
      warn: () => {},
    })
    await controller.setEnabled(false)
    const snapshot = controller.getSnapshot()
    expect(snapshot.state).toBe('inactive')
    expect(snapshot.enabled).toBe(false)
    expect(snapshot.preference).toBe(false)
    expect(subscription.unsubscribed).toBe(true)
    expect(attempted).toContain('/api/pwa-push/unsubscribe')
    expect(registered).toEqual([])
    controller.dispose()
  })

  test('disables the shipped notification row and inserts this bundle', () => {
    const patch = readFileSync(new URL('./cordis.patch.yml', import.meta.url), 'utf8')
    expect(patch).toContain('id: ui-session-notifications')
    expect(patch).toContain('disabled: true')
    expect(patch).toContain('id: pwa-push')
    expect(patch).toContain("name: '@ojii3/dsh-plugin-pwa-push'")
  })
})
