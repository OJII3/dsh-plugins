/** Browser transport router entry that composes the fetch and mux routers. */
import { VIRTUAL_SESSION_PREFIX, parseVirtualSessionId, virtualSessionId } from '../../virtual-session.js'
import { createTransportContext, endpointFromPathname } from './context.js'
import { createFetchRouter } from './fetch.js'
import { createMuxWebSocket } from './mux.js'

export { VIRTUAL_SESSION_PREFIX, parseVirtualSessionId, virtualSessionId }
export { ID_KEYS } from './ids.js'
export { installTransport } from './install.js'

export interface TransportRouterOptions {
  fetch?: (input: any, init?: RequestInit) => Promise<Response>
  WebSocket?: new (url: string) => any
  baseURI?: string
  apiRoot?: string
  eventsRefreshMs?: number
  eventsRetryMs?: number
  eventsRetryMaxMs?: number
  eventsHostsTimeoutMs?: number
  sessionsTimeoutMs?: number
  baselineTimeoutMs?: number
  streamBaselineTimeoutMs?: number
}

export interface TransportRouter {
  fetch: (input: any, init?: RequestInit) => Promise<Response>
  createWebSocket: (url: string) => any
  uploadFetch: (input: any, init?: RequestInit) => Promise<Response>
}

/** Extract the endpoint after `/api/` from a request URL. */
export function parseApiEndpoint(input: string | URL): string | null {
  try {
    const url = input instanceof URL ? input : new URL(input, 'http://localhost/')
    return endpointFromPathname(url.pathname)
  } catch {
    return null
  }
}

/** Create the transport router for the current page. */
export function createTransportRouter(options: TransportRouterOptions = {}): TransportRouter {
  const context = createTransportContext(options)
  const WebSocketImpl = options.WebSocket ?? (globalThis as any).WebSocket
  const { fetch, uploadFetch } = createFetchRouter(context)
  const createWebSocket = (url: string): any => createMuxWebSocket(context, WebSocketImpl, url)
  return { fetch, createWebSocket, uploadFetch }
}
