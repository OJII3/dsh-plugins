/** Host half of the multi-host hub: persisted host settings and aggregation routes. */
import { SCOPE, createHub } from './lib/hub.js'

/** Stable plugin name. */
export const name = 'multi-host-hub'

/** Host services required by the hub. */
export const inject = ['connection', 'credentials']

/**
 * Register the hub's authenticated routes and host monitors.
 * @param {any} ctx - Host plugin context.
 * @returns {Promise<void>} resolves after the first host read.
 */
export async function apply(ctx) {
  const hub = createHub({ credentials: ctx.credentials, logger: ctx.logger ?? console })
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
  ctx.effect(() => () => { hub.dispose() }, 'multi-host-hub: monitors')
  ctx.on('credentials/record-updated', (key) => {
    if (String(key).startsWith(`${SCOPE}/`)) {
      hub.invalidateAggregate()
      hub.refreshHosts().catch(() => {})
    }
  })
  await hub.start()
}
