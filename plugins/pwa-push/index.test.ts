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
import { en, ja, zh } from './src/client/locale.ts'
import { PushSync, type ClientTarget } from './src/client/state.ts'
import { HubNotificationBridge } from './src/hub.ts'
import { NotificationService, buildPayload } from './src/notify.ts'
import { PushSubscriptionStore, VapidKeyStore, normalizeSubscription } from './src/store.ts'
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
    await store.remove(subscription.endpoint)
    expect(await store.load()).toHaveLength(0)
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
    triggers.onTurnEnd('main', true)
    triggers.onAgentStatus(session, 'running')
    triggers.onAgentStatus(session, 'idle')
    expect(events).toHaveLength(2)
    expect(events[1].event).toEqual({ kind: 'turn', failed: true })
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
})

describe('Host routes', () => {
  test('exposes owner-only info, subscribe, and unsubscribe routes', async () => {
    const credentials = createCredentials()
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
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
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
    const registration = {
      active: {},
      pushManager: {
        getSubscription: async () => current,
        subscribe: async () => {
          current = subscription
          return subscription
        },
      },
    }
    const container = {
      getRegistration: async () => registration,
      register: async () => registration,
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    const storage = new Map<string, string>()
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

    await controller.setEnabled(false)
    expect(controller.getSnapshot().state).toBe('inactive')
    expect(unsubscribed).toBe(true)
    expect(calls.some(call => call.path === '/api/pwa-push/unsubscribe')).toBe(true)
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
