import { ROUTE_PATHS, TRANSPORT_MARKER } from '../protocol/routes.js'
import { requestJson } from './api.js'
import type { HubStore } from './store.js'

export type TransportProbeResult = 'available' | 'stale' | 'unknown'

/** Single place that reads the transport marker set by the injected script. */
export function transportAvailable(): boolean {
  return typeof globalThis !== 'undefined'
    && (globalThis as Record<string, unknown>)[TRANSPORT_MARKER] === true
}

/**
 * Probes the transport relay once when the marker is present. A 404 means the
 * injected script outlived its transport row, so the UI keeps the marker branch
 * and flags the mismatch for a reload prompt. Other failures are ignored so a
 * transient network error does not lock the UI into the stale state.
 */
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
