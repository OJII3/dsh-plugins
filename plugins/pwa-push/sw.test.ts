import { describe, expect, test } from 'bun:test'
import {
  handleNotificationClick,
  handlePushEvent,
  handlePushSubscriptionChange,
  installServiceWorkerListeners,
  isServiceWorkerScope,
  notificationOptionsFor,
  parsePushPayload,
  querySessionVisibility,
  type SwClient,
  type SwScope,
} from './src/sw.ts'

const ORIGIN = 'https://dsh.example.test'

function createScope(options: { clients?: SwClient[]; origin?: string } = {}) {
  const shown: Array<{ title: string; options: any }> = []
  const opened: string[] = []
  const subscribed: any[] = []
  const listeners = new Map<string, (event: any) => void>()
  const state = { skipped: false, claimed: false }
  const scope = {
    location: { origin: options.origin ?? ORIGIN },
    clients: {
      matchAll: async () => options.clients ?? [],
      claim: async () => { state.claimed = true },
      openWindow: async (url: string) => {
        opened.push(url)
        return null
      },
    },
    registration: {
      showNotification: async (title: string, notificationOptions: any) => {
        shown.push({ title, options: notificationOptions })
      },
      pushManager: {
        subscribe: async (subscribeOptions: any) => {
          subscribed.push(subscribeOptions)
          return {}
        },
      },
    },
    skipWaiting: async () => { state.skipped = true },
    addEventListener: (type: string, handler: (event: any) => void) => { listeners.set(type, handler) },
  }
  return { scope: scope as unknown as SwScope, shown, opened, subscribed, listeners, state }
}

function pushEvent(data: { json(): unknown } | null) {
  const pending: Promise<unknown>[] = []
  return {
    event: { data, waitUntil: (task: Promise<unknown>) => { pending.push(task) } },
    pending,
    done: () => Promise.all(pending),
  }
}

function clickEvent(data: unknown) {
  const pending: Promise<unknown>[] = []
  const state = { closed: false }
  return {
    event: {
      notification: { data, close: () => { state.closed = true } },
      waitUntil: (task: Promise<unknown>) => { pending.push(task) },
    },
    state,
    done: () => Promise.all(pending),
  }
}

function subscriptionChangeEvent(init: {
  newSubscription?: unknown
  oldSubscription?: { options?: { applicationServerKey?: unknown } } | null
}) {
  const pending: Promise<unknown>[] = []
  return {
    event: { ...init, waitUntil: (task: Promise<unknown>) => { pending.push(task) } },
    done: () => Promise.all(pending),
  }
}

describe('service worker payloads', () => {
  test('parses valid payloads and rejects malformed ones', () => {
    expect(parsePushPayload({
      version: 1,
      sessionId: 's1',
      title: 'Title',
      body: 'Body',
      tag: 'dsh-session-s1',
    })).toEqual({ sessionId: 's1', title: 'Title', body: 'Body', tag: 'dsh-session-s1', test: false })
    expect(parsePushPayload({
      version: 1,
      sessionId: 's1',
      title: 'Title',
      body: 'Body',
      tag: 'dsh-session-s1',
      test: true,
    })).toMatchObject({ test: true })
    expect(parsePushPayload({ sessionId: 's1', title: 'Title', body: 'Body' }))
      .toMatchObject({ tag: 'dsh-session-s1', test: false })
    expect(parsePushPayload(null)).toBeUndefined()
    expect(parsePushPayload('text')).toBeUndefined()
    expect(parsePushPayload({ sessionId: 's1', body: 'Body' })).toBeUndefined()
    expect(parsePushPayload({ sessionId: 's1', title: 'Title', body: '' })).toBeUndefined()
  })

  test('builds notification options with icon, badge, and data', () => {
    const options = notificationOptionsFor({
      sessionId: 's1',
      title: 'Title',
      body: 'Body',
      tag: 'tag',
      test: true,
    }, ORIGIN)
    expect(options).toEqual({
      body: 'Body',
      tag: 'tag',
      renotify: true,
      icon: `${ORIGIN}/icon-192.png`,
      badge: `${ORIGIN}/icon-192.png`,
      data: { sessionId: 's1', test: true },
    })
  })
})

describe('service worker visibility query', () => {
  test('suppresses only when a visible focused same-origin window confirms the session', async () => {
    const queries: unknown[] = []
    const confirming: SwClient = {
      url: `${ORIGIN}/`,
      visibilityState: 'visible',
      focused: true,
      postMessage: (message, transfer) => {
        queries.push(message)
        const port = transfer?.[0] as unknown as MessagePort
        port.postMessage({ type: 'dsh:session-visibility', sessionId: 's1', visible: true })
      },
    }
    const hidden: SwClient = {
      url: `${ORIGIN}/`,
      visibilityState: 'hidden',
      focused: true,
      postMessage: () => { throw new Error('hidden windows must not be asked') },
    }
    const unfocused: SwClient = {
      url: `${ORIGIN}/`,
      visibilityState: 'visible',
      focused: false,
      postMessage: () => { throw new Error('unfocused windows must not be asked') },
    }
    const foreign: SwClient = {
      url: 'https://other.example.test/',
      visibilityState: 'visible',
      focused: true,
      postMessage: () => { throw new Error('other origins must not be asked') },
    }
    expect(await querySessionVisibility([confirming, hidden, unfocused, foreign], 's1', {
      origin: ORIGIN,
      timeoutMs: 500,
    })).toBe(true)
    expect(queries).toEqual([{ type: 'dsh:session-visibility-query', sessionId: 's1' }])
  })

  test('does not suppress on a visible:false answer or without any eligible window', async () => {
    const denying: SwClient = {
      url: `${ORIGIN}/`,
      visibilityState: 'visible',
      focused: true,
      postMessage: (_message, transfer) => {
        const port = transfer?.[0] as unknown as MessagePort
        port.postMessage({ type: 'dsh:session-visibility', sessionId: 's1', visible: false })
      },
    }
    expect(await querySessionVisibility([denying], 's1', { origin: ORIGIN, timeoutMs: 500 })).toBe(false)
    expect(await querySessionVisibility([], 's1', { origin: ORIGIN, timeoutMs: 10 })).toBe(false)
    expect(await querySessionVisibility([denying], '', { origin: ORIGIN, timeoutMs: 10 })).toBe(false)
  })

  test('shows the notification when a window does not answer in time', async () => {
    const silent: SwClient = {
      url: `${ORIGIN}/`,
      visibilityState: 'visible',
      focused: true,
      postMessage: () => {},
    }
    const { event, done } = pushEvent({
      json: () => ({ version: 1, sessionId: 's1', title: 'Title', body: 'Body', tag: 'dsh-session-s1' }),
    })
    const { scope, shown } = createScope({ clients: [silent] })
    handlePushEvent(event as any, scope, { visibilityTimeoutMs: 20 })
    await done()
    expect(shown).toHaveLength(1)
    expect(shown[0]?.title).toBe('Title')
    expect(shown[0]?.options).toMatchObject({
      body: 'Body',
      tag: 'dsh-session-s1',
      renotify: true,
      icon: `${ORIGIN}/icon-192.png`,
      badge: `${ORIGIN}/icon-192.png`,
      data: { sessionId: 's1', test: false },
    })
  })

  test('suppresses the notification when a window confirms the session is showing', async () => {
    const confirming: SwClient = {
      url: `${ORIGIN}/`,
      visibilityState: 'visible',
      focused: true,
      postMessage: (_message, transfer) => {
        const port = transfer?.[0] as unknown as MessagePort
        port.postMessage({ type: 'dsh:session-visibility', sessionId: 's1', visible: true })
      },
    }
    const { event, done } = pushEvent({
      json: () => ({ version: 1, sessionId: 's1', title: 'Title', body: 'Body', tag: 'tag' }),
    })
    const { scope, shown } = createScope({ clients: [confirming] })
    handlePushEvent(event as any, scope)
    await done()
    expect(shown).toHaveLength(0)
  })

  test('ignores malformed push payloads', async () => {
    const { scope, shown } = createScope()
    const malformed = pushEvent({ json: () => ({ title: 'Title' }) })
    handlePushEvent(malformed.event as any, scope)
    expect(malformed.pending).toHaveLength(1)
    await malformed.done()
    expect(shown).toHaveLength(0)
    const broken = pushEvent({ json: () => { throw new SyntaxError('bad json') } })
    handlePushEvent(broken.event as any, scope)
    expect(broken.pending).toHaveLength(1)
    await broken.done()
    expect(shown).toHaveLength(0)
    const empty = pushEvent(null)
    handlePushEvent(empty.event as any, scope)
    expect(empty.pending).toHaveLength(1)
    await empty.done()
    expect(shown).toHaveLength(0)
  })
})

describe('service worker notification clicks', () => {
  test('focuses the focused window client and posts the session id', async () => {
    const firstMessages: unknown[] = []
    const secondMessages: unknown[] = []
    const focused: string[] = []
    const first: SwClient = {
      url: `${ORIGIN}/a`,
      focused: false,
      postMessage: (message) => { firstMessages.push(message) },
      focus: async () => { focused.push('first') },
    }
    const second: SwClient = {
      url: `${ORIGIN}/b`,
      focused: true,
      postMessage: (message) => { secondMessages.push(message) },
      focus: async () => { focused.push('second') },
    }
    const { event, state, done } = clickEvent({ sessionId: 's1', test: false })
    const { scope, opened } = createScope({ clients: [first, second] })
    handleNotificationClick(event as any, scope)
    await done()
    expect(state.closed).toBe(true)
    expect(focused).toEqual(['second'])
    expect(secondMessages).toEqual([{ type: 'dsh:session-notification', sessionId: 's1' }])
    expect(firstMessages).toEqual([])
    expect(opened).toEqual([])
  })

  test('does not post a session message for test notifications', async () => {
    const messages: unknown[] = []
    const client: SwClient = {
      url: `${ORIGIN}/`,
      focused: true,
      postMessage: (message) => { messages.push(message) },
      focus: async () => {},
    }
    const { event, done } = clickEvent({ sessionId: 'pwa-push-test', test: true })
    const { scope } = createScope({ clients: [client] })
    handleNotificationClick(event as any, scope)
    await done()
    expect(messages).toEqual([])
  })

  test('opens the app with the session hash when no window is open', async () => {
    const { event, done } = clickEvent({ sessionId: 'mhh:host-a:s1', test: false })
    const { scope, opened } = createScope({ clients: [] })
    handleNotificationClick(event as any, scope)
    await done()
    expect(opened).toEqual([`${ORIGIN}/#session=${encodeURIComponent('mhh:host-a:s1')}`])
  })

  test('opens the origin root for test notifications and missing session ids', async () => {
    const test = clickEvent({ sessionId: 'pwa-push-test', test: true })
    const testScope = createScope({ clients: [] })
    handleNotificationClick(test.event as any, testScope.scope)
    await test.done()
    expect(testScope.opened).toEqual([`${ORIGIN}/`])
    const missing = clickEvent({ test: false })
    const missingScope = createScope({ clients: [] })
    handleNotificationClick(missing.event as any, missingScope.scope)
    await missing.done()
    expect(missingScope.opened).toEqual([`${ORIGIN}/`])
  })
})

describe('service worker subscription changes', () => {
  test('resubscribes with the old application server key and notifies same-origin windows', async () => {
    const messages: unknown[] = []
    const client: SwClient = { url: `${ORIGIN}/`, postMessage: (message) => { messages.push(message) } }
    const foreign: SwClient = { url: 'https://other.example.test/', postMessage: (message) => { messages.push(message) } }
    const { scope, subscribed } = createScope({ clients: [client, foreign] })
    const options = { userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3]) }
    const { event, done } = subscriptionChangeEvent({
      newSubscription: null,
      oldSubscription: { options },
    })
    handlePushSubscriptionChange(event as any, scope)
    await done()
    expect(subscribed).toEqual([options])
    expect(messages).toEqual([{ type: 'dsh:push-subscription-changed' }])
  })

  test('skips resubscription when a new subscription exists or the old key is missing', async () => {
    const { scope, subscribed } = createScope()
    const existing = subscriptionChangeEvent({
      newSubscription: {},
      oldSubscription: { options: { applicationServerKey: new Uint8Array([1]) } },
    })
    handlePushSubscriptionChange(existing.event as any, scope)
    await existing.done()
    const noKey = subscriptionChangeEvent({ newSubscription: null, oldSubscription: { options: {} } })
    handlePushSubscriptionChange(noKey.event as any, scope)
    await noKey.done()
    const noOld = subscriptionChangeEvent({ newSubscription: null, oldSubscription: null })
    handlePushSubscriptionChange(noOld.event as any, scope)
    await noOld.done()
    expect(subscribed).toEqual([])
  })
})

describe('service worker bootstrap', () => {
  test('detects a capability-complete worker scope and skips the Bun global', () => {
    expect(isServiceWorkerScope(globalThis)).toBe(false)
    const { scope } = createScope()
    expect(isServiceWorkerScope(scope)).toBe(true)
    expect(isServiceWorkerScope({ ...scope, skipWaiting: undefined })).toBe(false)
    expect(isServiceWorkerScope({ ...scope, addEventListener: undefined })).toBe(false)
    const { showNotification: _showNotification, ...registration } = (scope as any).registration
    expect(isServiceWorkerScope({ ...scope, registration })).toBe(false)
    const { matchAll: _matchAll, ...clients } = (scope as any).clients
    expect(isServiceWorkerScope({ ...scope, clients })).toBe(false)
  })

  test('installs lifecycle, push, click, and subscription listeners without a fetch handler', async () => {
    const { scope, listeners, state } = createScope()
    installServiceWorkerListeners(scope)
    expect([...listeners.keys()].sort()).toEqual([
      'activate',
      'install',
      'notificationclick',
      'push',
      'pushsubscriptionchange',
    ])
    expect(listeners.has('fetch')).toBe(false)
    const pending: Promise<unknown>[] = []
    const event = { waitUntil: (task: Promise<unknown>) => { pending.push(task) } }
    listeners.get('install')?.(event)
    listeners.get('activate')?.(event)
    await Promise.all(pending)
    expect(state.skipped).toBe(true)
    expect(state.claimed).toBe(true)
  })
})
