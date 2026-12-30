import { SCOPE, createHub } from './hub.js'
import type { CredentialsService } from './hub.js'

interface HostContext {
  credentials: CredentialsService
  logger?: { warn: (...args: unknown[]) => void }
  connection: {
    fetch: {
      register(route: {
        path: string
        methods: string[]
        requestBody: string
        fetch: (request: Request) => Promise<Response>
      }): unknown
    }
  }
  effect(fn: () => unknown, label?: string): unknown
  on(event: string, handler: (key: unknown) => void): unknown
}

/** Stable plugin name. */
export const name = 'multi-host-hub'

/** Host services required by the hub. */
export const inject = ['connection', 'credentials']

export async function apply(ctx: HostContext): Promise<void> {
  const hub = createHub({
    credentials: ctx.credentials,
    logger: ctx.logger ?? console,
  })
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/multi-host-hub/hosts',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: request => hub.handleHosts(request),
  }), 'multi-host-hub: hosts route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/multi-host-hub/aggregate',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: () => hub.handleAggregate(),
  }), 'multi-host-hub: aggregate route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/multi-host-hub/oauth/callback',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => hub.handleOAuthCallback(request),
  }), 'multi-host-hub: oauth callback route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/multi-host-hub/session',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => hub.handleSession(request),
  }), 'multi-host-hub: session route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/multi-host-hub/session/follow',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => hub.handleSessionFollow(request),
  }), 'multi-host-hub: session follow route')
  ctx.effect(() => () => { hub.dispose() }, 'multi-host-hub: monitors')
  ctx.on('credentials/record-updated', (key) => {
    const recordKey = String(key)
    if (!recordKey.startsWith(`${SCOPE}/`)) return
    hub.invalidateAggregate()
    hub.refreshHosts().catch(() => {})
  })
  await hub.start()
}
