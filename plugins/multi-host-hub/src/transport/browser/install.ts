import { TRANSPORT_MARKER } from '../../protocol/routes.js'
import { createTransportRouter } from './index.js'
import type { TransportRouter, TransportRouterOptions } from './index.js'

export function installTransport(options: TransportRouterOptions = {}): TransportRouter | null {
  const globals = globalThis as {
    __DSH_TRANSPORT__?: unknown
    __DSH_FILE_UPLOAD__?: { fetch?: unknown }
  } & Record<string, unknown>
  if (globals.__DSH_TRANSPORT__ !== undefined) return null
  const router = createTransportRouter(options)
  globals.__DSH_TRANSPORT__ = { fetch: router.fetch, createWebSocket: router.createWebSocket }
  if (globals.__DSH_FILE_UPLOAD__ === undefined) {
    globals.__DSH_FILE_UPLOAD__ = { fetch: router.uploadFetch }
  }
  globals[TRANSPORT_MARKER] = true
  return router
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  installTransport()
}
