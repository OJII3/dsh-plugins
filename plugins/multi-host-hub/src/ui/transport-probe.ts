import { ROUTE_PATHS, TRANSPORT_MARKER } from '../protocol/routes.js'
import { requestJson } from './api.js'
import type { HubStore } from './store.js'

export type TransportProbeResult = 'available' | 'stale' | 'unknown'

export function transportAvailable(): boolean {
  return typeof globalThis !== 'undefined'
    && (globalThis as Record<string, unknown>)[TRANSPORT_MARKER] === true
}

export async function probeTransport(store: Pick<HubStore, 'markTransportStale'>): Promise<TransportProbeResult> {
  if (!transportAvailable()) return 'unknown'
  try {
    const result = await requestJson(ROUTE_PATHS.transportSessions)
    if (result.status === 404) {
      store.markTransportStale()
      return 'stale'
    }
    return result.ok ? 'available' : 'unknown'
  } catch {
    return 'unknown'
  }
}
