import { basename } from 'node:path'
import { readFileSync } from 'node:fs'
import { HubNotificationBridge, type HubService } from './hub.ts'
import { NotificationService } from './notify.ts'
import {
  INFO_PATH,
  SERVICE_WORKER_PATH,
  SUBSCRIBE_PATH,
  TEST_PATH,
  UNSUBSCRIBE_PATH,
  isRecord,
  type InfoResponse,
  type TestResponse,
} from './shared.ts'
import {
  PushStoreError,
  PushSubscriptionStore,
  VAPID_KEY,
  VapidKeyStore,
  isValidLocale,
  isValidPushEndpoint,
  type CredentialsService,
  type Logger,
} from './store.ts'
import { LocalNotificationTriggers, type SessionLike } from './triggers.ts'
import { generateVapidKeys } from './web-push.ts'

interface HostConnectionFetch {
  register(route: {
    path: string
    methods: readonly ('GET' | 'HEAD' | 'POST')[]
    requestBody: 'buffered' | 'streaming'
    fetch: (request: Request) => Promise<Response>
  }): () => Promise<void>
}

interface HostContext {
  credentials: CredentialsService
  connection: { fetch: HostConnectionFetch }
  logger?: Logger
  effect(fn: () => unknown, label?: string): unknown
  on(event: string, handler: (...args: any[]) => any, options?: { prepend?: boolean }): unknown
  get?(name: string): unknown
  inject(deps: string[], callback: (ctx: any) => void): unknown
}

const SUBJECT = 'https://github.com/OJII3/dsh-plugins'
const TTL_SECONDS = 86_400
const TITLE_MAX_BYTES = 120
const SEND_TIMEOUT_MS = 10_000
const MAX_SUBSCRIPTIONS = 32
const INPUT_DELAY_MS = 1_500
const MAX_BODY_BYTES = 64 * 1024

export const name = 'pwa-push'

export const inject = ['connection', 'credentials']

class HttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'HttpError'
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

function errorResponse(error: string, status: number): Response {
  return jsonResponse({ ok: false, error }, status)
}

async function readJson(request: Request): Promise<unknown> {
  const declared = request.headers.get('content-length')
  if (declared !== null) {
    const length = Number(declared)
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
      throw new HttpError('request body is too large', 413)
    }
  }
  const text = await request.text()
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) throw new HttpError('request body is too large', 413)
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError('request body must be JSON', 400)
  }
}

function titleOf(ctx: HostContext, session: SessionLike): string | undefined {
  try {
    const service = ctx.get?.('sessionTitle') as
      | { get?: (session: unknown) => { title?: string } | undefined }
      | undefined
    const title = service?.get?.(session)?.title
    if (typeof title === 'string' && title.trim() !== '') return title.trim()
  } catch {}
  const cwd = session.header.cwd
  if (typeof cwd === 'string' && cwd !== '') {
    const base = basename(cwd)
    if (base !== '') return base
  }
  return undefined
}

export function apply(ctx: HostContext): void {
  const logger: Logger = ctx.logger ?? console
  const store = new PushSubscriptionStore(ctx.credentials, logger, MAX_SUBSCRIPTIONS)
  const vapid = new VapidKeyStore(ctx.credentials)
  const notifications = new NotificationService({
    store,
    vapid,
    subject: SUBJECT,
    ttlSeconds: TTL_SECONDS,
    titleMaxBytes: TITLE_MAX_BYTES,
    timeoutMs: SEND_TIMEOUT_MS,
    logger,
  })
  const triggers = new LocalNotificationTriggers({
    notify: (draft) => { notifications.deliverInBackground(draft) },
    titleOf: session => titleOf(ctx, session),
    inputDelayMs: INPUT_DELAY_MS,
  })

  ctx.on('session/event', (session: SessionLike, event: any) => {
    if (event?.type !== 'turn/end') return
    if (session?.header?.origin === 'subagent') return
    triggers.onTurnEnd(session, event.data?.reason?.kind)
  })
  ctx.on('agent/status', (payload: any) => {
    const agent = payload?.agent
    if (agent?.session === undefined) return
    triggers.onAgentStatus(agent.session, payload.status)
  })
  ctx.on('agent/disposed', (payload: any) => {
    const sessionId = payload?.agent?.session?.id
    if (typeof sessionId === 'string') triggers.forget(sessionId)
  })
  ctx.on('session/disposed', (session: SessionLike) => {
    triggers.forget(session.id)
  })
  ctx.on('credentials/record-updated', (key: unknown) => {
    if (key === VAPID_KEY) vapid.invalidate()
  })
  ctx.on('approval/request', (request: any, next: () => Promise<unknown>) => {
    return triggers.observeInput(request.agent.session, 'approval', next)
  }, { prepend: true })
  ctx.on('user-questions/request', (request: any, next: () => Promise<unknown>) => {
    const agent = request.agent
    if (agent === undefined) return next()
    return triggers.observeInput(agent.session, 'question', next)
  }, { prepend: true })

  const handleInfo = async (): Promise<Response> => {
    try {
      const keys = await vapid.loadOrCreate(generateVapidKeys)
      const subscriptions = await store.load()
      const hub = ctx.get?.('multiHostHub') as HubService | undefined
      const body: InfoResponse = {
        enabled: true,
        publicKey: keys.publicKey,
        subscriptions: subscriptions.length,
        hub: hub !== undefined,
        hosts: hub?.hosts().map(host => ({ id: host.id, name: host.name })) ?? [],
      }
      return jsonResponse(body)
    } catch (error) {
      logger.warn(`pwa-push: push state is unavailable (${error instanceof Error ? error.name : 'unknown'})`)
      const body: InfoResponse = {
        enabled: false,
        publicKey: null,
        reason: 'unavailable',
        subscriptions: 0,
        hub: false,
        hosts: [],
      }
      return jsonResponse(body)
    }
  }

  const handleSubscribe = async (request: Request): Promise<Response> => {
    try {
      const body = await readJson(request)
      if (!isRecord(body) || !isRecord(body.subscription) || !isValidLocale(body.locale)) {
        throw new HttpError('subscription and locale are required', 400)
      }
      const keys = await vapid.loadOrCreate(generateVapidKeys)
      await store.upsert(body.subscription as any, body.locale, Date.now(), keys.publicKey)
      return jsonResponse({ ok: true })
    } catch (error) {
      if (error instanceof HttpError) return errorResponse(error.message, error.status)
      if (error instanceof PushStoreError) return errorResponse(error.message, 400)
      logger.warn(`pwa-push: subscription could not be stored (${error instanceof Error ? error.name : 'unknown'})`)
      return errorResponse('subscription could not be stored', 500)
    }
  }

  const handleUnsubscribe = async (request: Request): Promise<Response> => {
    try {
      const body = await readJson(request)
      if (!isRecord(body) || !isValidPushEndpoint(body.endpoint)) {
        throw new HttpError('endpoint is invalid', 400)
      }
      await store.remove(body.endpoint)
      return jsonResponse({ ok: true })
    } catch (error) {
      if (error instanceof HttpError) return errorResponse(error.message, error.status)
      if (error instanceof PushStoreError) return errorResponse(error.message, 400)
      logger.warn(`pwa-push: subscription could not be removed (${error instanceof Error ? error.name : 'unknown'})`)
      return errorResponse('subscription could not be removed', 500)
    }
  }

  const handleTest = async (): Promise<Response> => {
    try {
      const report = await notifications.sendTest()
      const body: TestResponse = { ok: true, sent: report.sent, total: report.total }
      return jsonResponse(body)
    } catch (error) {
      logger.warn(`pwa-push: test notification failed (${error instanceof Error ? error.name : 'unknown'})`)
      return errorResponse('test notification failed', 500)
    }
  }

  const handleServiceWorker = async (): Promise<Response> => {
    let script: string
    try {
      script = readFileSync(new URL('./sw.js', import.meta.url), 'utf8')
    } catch {
      logger.warn('pwa-push: service worker script is missing')
      return new Response('service worker is unavailable', {
        status: 503,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
        },
      })
    }
    return new Response(script, {
      status: 200,
      headers: {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'no-store',
      },
    })
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: INFO_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: () => handleInfo(),
  }), 'pwa-push: info route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: SUBSCRIBE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: handleSubscribe,
  }), 'pwa-push: subscribe route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: UNSUBSCRIBE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: handleUnsubscribe,
  }), 'pwa-push: unsubscribe route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: TEST_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: () => handleTest(),
  }), 'pwa-push: test route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: SERVICE_WORKER_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: () => handleServiceWorker(),
  }), 'pwa-push: service worker route')

  ctx.inject(['multiHostHub'], (hubCtx: any) => {
    const bridge = new HubNotificationBridge({
      hub: hubCtx.multiHostHub as HubService,
      notify: (draft) => { notifications.deliverInBackground(draft) },
      logger,
      inputDelayMs: INPUT_DELAY_MS,
    })
    hubCtx.effect(() => {
      bridge.start()
      return () => { bridge.stop() }
    }, 'pwa-push: hub notifications')
  })

  ctx.effect(() => () => {
    triggers.dispose()
    return notifications.shutdown()
  }, 'pwa-push: notification lifetime')
}
